import type { PrismaService } from '../../../database/prisma.service';
import { TransactionContext } from '../../../database/transaction-context';
import { createEnvelope } from '../../message-envelope';
import { PrismaOutboxStore } from './prisma-outbox.store';
import { PrismaProcessedMessageStore } from './prisma-processed-message.store';
import { PrismaTransactionRunner } from './prisma-transaction-runner';

const row = (n: number) => ({
  messageId: `m${n}`,
  destination: 'workshop.events',
  type: `t${n}`,
  version: 1,
  sagaId: 's',
  correlationId: 'c',
  payload: { n },
  occurredAt: new Date('2026-01-01T00:00:00Z'),
});

function fakePrisma(
  locked = true,
  rows: (ReturnType<typeof row> & { traceContext?: unknown })[] = [
    row(1),
    row(2),
  ],
) {
  const client = {
    $queryRaw: jest.fn().mockResolvedValue([{ locked }]),
    outboxMessage: {
      create: jest.fn().mockResolvedValue(undefined),
      findMany: jest.fn().mockResolvedValue(rows),
      update: jest.fn().mockResolvedValue(undefined),
    },
    processedMessage: { createMany: jest.fn() },
  };
  const prisma = {
    ...client,
    $transaction: jest.fn((work: (tx: typeof client) => Promise<unknown>) =>
      work(client),
    ),
  };
  return {
    client,
    context: new TransactionContext(prisma as unknown as PrismaService),
    prisma,
  };
}

describe('stores do Postgres', () => {
  it('grava o envelope no outbox', async () => {
    const { client, context } = fakePrisma();
    const envelope = createEnvelope(
      'a.b',
      { x: 1 },
      {
        sagaId: 's',
        correlationId: 'c',
      },
    );
    await new PrismaOutboxStore(context).add('workshop.events', envelope);
    expect(client.outboxMessage.create).toHaveBeenCalledWith({
      data: {
        messageId: envelope.messageId,
        destination: 'workshop.events',
        type: 'a.b',
        version: 1,
        sagaId: 's',
        correlationId: 'c',
        payload: { x: 1 },
        occurredAt: new Date(envelope.occurredAt),
        traceContext: undefined,
      },
    });
  });

  it('conta as mensagens pendentes', async () => {
    const { client, context } = fakePrisma();
    Object.assign(client.outboxMessage, {
      count: jest.fn().mockResolvedValue(4),
    });
    expect(await new PrismaOutboxStore(context).countPending()).toBe(4);
  });

  it('publica em ordem e marca cada mensagem depois de publicar', async () => {
    const { client, context } = fakePrisma();
    const calls: string[] = [];
    client.outboxMessage.update.mockImplementation(
      ({ where }: { where: { messageId: string } }) => {
        calls.push(`mark ${where.messageId}`);
        return Promise.resolve();
      },
    );
    const count = await new PrismaOutboxStore(context).publishPending(
      10,
      ({ envelope }) => {
        calls.push(`publish ${envelope.messageId}`);
        return Promise.resolve();
      },
    );
    expect(count).toBe(2);
    expect(calls).toEqual(['publish m1', 'mark m1', 'publish m2', 'mark m2']);
    expect(client.outboxMessage.findMany).toHaveBeenCalledWith({
      where: { publishedAt: null },
      orderBy: { sequence: 'asc' },
      take: 10,
    });
  });

  it('entrega o contexto de trace guardado na linha', async () => {
    const traceContext = { traceparent: '00-abc-def-01' };
    const { context } = fakePrisma(true, [{ ...row(1), traceContext }, row(2)]);
    const received: unknown[] = [];
    await new PrismaOutboxStore(context).publishPending(10, (record) => {
      received.push(record.traceContext);
      return Promise.resolve();
    });
    expect(received).toEqual([traceContext, undefined]);
  });

  it('não publica quando outra réplica tem o lock', async () => {
    const { client, context } = fakePrisma(false);
    const publish = jest.fn();
    expect(
      await new PrismaOutboxStore(context).publishPending(10, publish),
    ).toBe(0);
    expect(publish).not.toHaveBeenCalled();
    expect(client.outboxMessage.findMany).not.toHaveBeenCalled();
  });

  it('para na primeira falha sem marcar a mensagem', async () => {
    const { client, context } = fakePrisma();
    await expect(
      new PrismaOutboxStore(context).publishPending(10, () =>
        Promise.reject(new Error('broker fora')),
      ),
    ).rejects.toThrow('broker fora');
    expect(client.outboxMessage.update).not.toHaveBeenCalled();
  });

  it.each([
    [1, true],
    [0, false],
  ])('inbox com %i linha inserida responde %s', async (count, expected) => {
    const { client, context } = fakePrisma();
    client.processedMessage.createMany.mockResolvedValue({ count });
    expect(
      await new PrismaProcessedMessageStore(context).markProcessed('m', 't'),
    ).toBe(expected);
    expect(client.processedMessage.createMany).toHaveBeenCalledWith({
      data: [{ messageId: 'm', type: 't' }],
      skipDuplicates: true,
    });
  });

  it('reaproveita a transação aberta', async () => {
    const { prisma, context } = fakePrisma();
    const runner = new PrismaTransactionRunner(context);
    const result = await runner.run(() =>
      runner.run(() => Promise.resolve(context.active)),
    );
    expect(result).toBe(true);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(context.active).toBe(false);
  });
});
