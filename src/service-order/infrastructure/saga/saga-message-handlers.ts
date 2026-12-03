import type { MessageEnvelope } from '../../../messaging/message-envelope';
import type { MessageHandler } from '../../../messaging/message-handler';
import { PermanentMessageError } from '../../../messaging/permanent-message.error';
import type { HandleSagaEventUseCase } from '../../application/saga/handle-saga-event.use-case';
import {
  INBOUND_EVENTS,
  type InboundEventType,
} from '../../application/saga/saga-events';
import type { ContractValidator } from './contract-validator';

export function createSagaMessageHandlers(
  handleEvent: HandleSagaEventUseCase,
  contracts: ContractValidator,
): MessageHandler[] {
  return Object.values(INBOUND_EVENTS).map((type: InboundEventType) => ({
    type,
    async handle({ version, payload }: MessageEnvelope): Promise<void> {
      try {
        contracts.assertValid(type, version, payload);
      } catch (error) {
        throw new PermanentMessageError(
          error instanceof Error ? error.message : String(error),
        );
      }
      const { orderId, reason } = payload as {
        orderId: string;
        reason?: string;
      };
      await handleEvent.execute({ type, orderId, reason });
    },
  }));
}
