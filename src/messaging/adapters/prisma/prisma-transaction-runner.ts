import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../../database/transaction-context';
import { TransactionRunner } from '../../transaction/transaction-runner';

@Injectable()
export class PrismaTransactionRunner extends TransactionRunner {
  constructor(private readonly context: TransactionContext) {
    super();
  }

  run<T>(work: () => Promise<T>): Promise<T> {
    return this.context.run(work);
  }
}
