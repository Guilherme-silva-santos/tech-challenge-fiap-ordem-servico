import { Injectable } from '@nestjs/common';
import { ImmediateTransactionRunner } from '../transaction/transaction-runner';

export abstract class ProcessedMessageStore {
  abstract markProcessed(messageId: string, type: string): Promise<boolean>;
}

@Injectable()
export class InMemoryProcessedMessageStore extends ProcessedMessageStore {
  private readonly processed = new Set<string>();

  constructor(private readonly transactions: ImmediateTransactionRunner) {
    super();
  }

  markProcessed(messageId: string): Promise<boolean> {
    if (this.processed.has(messageId)) return Promise.resolve(false);
    this.processed.add(messageId);
    this.transactions.onRollback(() => this.processed.delete(messageId));
    return Promise.resolve(true);
  }
}
