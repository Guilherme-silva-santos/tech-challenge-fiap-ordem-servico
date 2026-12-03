import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { TransactionContext } from '../../../database/transaction-context';
import {
  captureTraceContext,
  type TraceCarrier,
} from '../../../observability/trace-context';
import type { MessageEnvelope } from '../../message-envelope';
import { type OutboxPublish, OutboxStore } from '../../outbox/outbox.store';

const RELAY_LOCK = 'service-order-service.outbox-relay';

@Injectable()
export class PrismaOutboxStore extends OutboxStore {
  constructor(private readonly context: TransactionContext) {
    super();
  }

  async add(destination: string, envelope: MessageEnvelope): Promise<void> {
    await this.context.client().outboxMessage.create({
      data: {
        messageId: envelope.messageId,
        destination,
        type: envelope.type,
        version: envelope.version,
        sagaId: envelope.sagaId,
        correlationId: envelope.correlationId,
        payload: envelope.payload as Prisma.InputJsonValue,
        occurredAt: new Date(envelope.occurredAt),
        traceContext: captureTraceContext(),
      },
    });
  }

  countPending(): Promise<number> {
    return this.context
      .client()
      .outboxMessage.count({ where: { publishedAt: null } });
  }

  publishPending(limit: number, publish: OutboxPublish): Promise<number> {
    return this.context.run(async () => {
      const tx = this.context.client();
      const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtext(${RELAY_LOCK})) AS locked
      `;
      if (!locked) return 0;
      const rows = await tx.outboxMessage.findMany({
        where: { publishedAt: null },
        orderBy: { sequence: 'asc' },
        take: limit,
      });
      for (const row of rows) {
        await publish({
          destination: row.destination,
          envelope: {
            messageId: row.messageId,
            type: row.type,
            version: row.version,
            sagaId: row.sagaId,
            correlationId: row.correlationId,
            occurredAt: row.occurredAt.toISOString(),
            payload: row.payload,
          },
          traceContext: (row.traceContext ?? undefined) as
            TraceCarrier | undefined,
        });
        await tx.outboxMessage.update({
          where: { messageId: row.messageId },
          data: { publishedAt: new Date() },
        });
      }
      return rows.length;
    });
  }
}
