import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { createEnvelope } from '../../../messaging/message-envelope';
import { MessagingConfig } from '../../../messaging/messaging.config';
import { OutboxStore } from '../../../messaging/outbox/outbox.store';
import { currentSagaContext } from '../../../saga-context/saga-context';
import { SagaEventPublisher } from '../../application/saga/saga-event.publisher';
import type { OutboundPayloads } from '../../application/saga/saga-events';
import { ContractValidator } from './contract-validator';

const VERSION = 1;

@Injectable()
export class OutboxSagaEventPublisher extends SagaEventPublisher {
  constructor(
    private readonly outbox: OutboxStore,
    private readonly config: MessagingConfig,
    private readonly contracts: ContractValidator,
  ) {
    super();
  }

  async publish<T extends keyof OutboundPayloads>(
    type: T,
    payload: OutboundPayloads[T],
  ): Promise<void> {
    this.contracts.assertValid(type, VERSION, payload);
    const correlationId = currentSagaContext()?.correlationId ?? randomUUID();
    await this.outbox.add(
      this.config.exchange,
      createEnvelope(type, payload, {
        sagaId: payload.orderId,
        correlationId,
        version: VERSION,
      }),
    );
  }
}
