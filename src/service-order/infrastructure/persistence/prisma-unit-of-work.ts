import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../../database/transaction-context';
import { UnitOfWork } from '../../application/ports/unit-of-work';

@Injectable()
export class PrismaUnitOfWork extends UnitOfWork {
  constructor(private readonly transactions: TransactionContext) {
    super();
  }

  run<T>(work: () => Promise<T>): Promise<T> {
    return this.transactions.run(work);
  }
}
