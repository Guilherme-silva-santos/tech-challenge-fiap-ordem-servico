import { Injectable, Logger } from '@nestjs/common';
import { ProcessedMessageStore } from './idempotency/processed-message.store';
import type { MessageHandler } from './message-handler';
import type { MessageEnvelope } from './message-envelope';
import { TransactionRunner } from './transaction/transaction-runner';
import { runInSagaContext } from '../saga-context/saga-context';

export type DispatchOutcome = 'processed' | 'duplicate' | 'unhandled';

@Injectable()
export class MessageDispatcher {
  private readonly logger = new Logger(MessageDispatcher.name);
  private readonly handlers = new Map<string, MessageHandler>();

  constructor(
    private readonly processed: ProcessedMessageStore,
    private readonly transactions: TransactionRunner,
  ) {}

  register(handler: MessageHandler): void {
    if (this.handlers.has(handler.type)) {
      throw new Error(`Já existe handler para "${handler.type}".`);
    }
    this.handlers.set(handler.type, handler);
  }

  types(): string[] {
    return [...this.handlers.keys()];
  }

  dispatch(envelope: MessageEnvelope): Promise<DispatchOutcome> {
    const { sagaId, correlationId, messageId, type } = envelope;
    return runInSagaContext({ sagaId, correlationId }, async () => {
      const handler = this.handlers.get(type);
      if (!handler) {
        this.logger.warn(
          `Sem handler para "${type}"; mensagem ${messageId} descartada`,
        );
        return 'unhandled';
      }
      return this.transactions.run(async () => {
        if (!(await this.processed.markProcessed(messageId, type))) {
          this.logger.log(`Mensagem ${messageId} já processada; ignorada`);
          return 'duplicate';
        }
        await handler.handle(envelope);
        return 'processed';
      });
    });
  }
}
