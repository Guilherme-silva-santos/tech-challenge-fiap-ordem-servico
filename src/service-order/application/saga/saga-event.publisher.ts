import type { OutboundPayloads } from './saga-events';

export abstract class SagaEventPublisher {
  abstract publish<T extends keyof OutboundPayloads>(
    type: T,
    payload: OutboundPayloads[T],
  ): Promise<void>;
}
