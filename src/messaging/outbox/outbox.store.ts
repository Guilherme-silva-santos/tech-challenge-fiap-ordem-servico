import { Injectable } from '@nestjs/common';
import {
  captureTraceContext,
  type TraceCarrier,
} from '../../observability/trace-context';
import type { MessageEnvelope } from '../message-envelope';

export type OutboxRecord = {
  destination: string;
  envelope: MessageEnvelope;
  traceContext?: TraceCarrier;
};

export type OutboxPublish = (record: OutboxRecord) => Promise<void>;

export abstract class OutboxStore {
  abstract add(destination: string, envelope: MessageEnvelope): Promise<void>;
  abstract publishPending(
    limit: number,
    publish: OutboxPublish,
  ): Promise<number>;
  abstract countPending(): Promise<number>;
}

@Injectable()
export class InMemoryOutboxStore extends OutboxStore {
  private readonly pending = new Map<string, OutboxRecord>();

  add(destination: string, envelope: MessageEnvelope): Promise<void> {
    this.pending.set(envelope.messageId, {
      destination,
      envelope,
      traceContext: captureTraceContext(),
    });
    return Promise.resolve();
  }

  async publishPending(limit: number, publish: OutboxPublish): Promise<number> {
    const batch = [...this.pending.values()].slice(0, limit);
    for (const record of batch) {
      await publish(record);
      this.pending.delete(record.envelope.messageId);
    }
    return batch.length;
  }

  countPending(): Promise<number> {
    return Promise.resolve(this.pending.size);
  }

  get size(): number {
    return this.pending.size;
  }
}
