import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';

export abstract class TransactionRunner {
  abstract run<T>(work: () => Promise<T>): Promise<T>;
}

type Rollback = () => void;

@Injectable()
export class ImmediateTransactionRunner extends TransactionRunner {
  private readonly storage = new AsyncLocalStorage<Rollback[]>();

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.storage.getStore()) return work();
    const rollbacks: Rollback[] = [];
    try {
      return await this.storage.run(rollbacks, work);
    } catch (error) {
      rollbacks.reverse().forEach((rollback) => rollback());
      throw error;
    }
  }

  onRollback(rollback: Rollback): void {
    this.storage.getStore()?.push(rollback);
  }
}
