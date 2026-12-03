import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../../database/transaction-context';
import { ProcessedMessageStore } from '../../idempotency/processed-message.store';

@Injectable()
export class PrismaProcessedMessageStore extends ProcessedMessageStore {
  constructor(private readonly context: TransactionContext) {
    super();
  }

  async markProcessed(messageId: string, type: string): Promise<boolean> {
    const { count } = await this.context.client().processedMessage.createMany({
      data: [{ messageId, type }],
      skipDuplicates: true,
    });
    return count === 1;
  }
}
