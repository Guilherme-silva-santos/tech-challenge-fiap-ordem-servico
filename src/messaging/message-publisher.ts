import type { MessageEnvelope } from './message-envelope';

export abstract class MessagePublisher {
  abstract publish(
    destination: string,
    envelope: MessageEnvelope,
  ): Promise<void>;
}
