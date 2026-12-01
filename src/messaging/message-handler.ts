import type { MessageEnvelope } from './message-envelope';

export interface MessageHandler<T = unknown> {
  readonly type: string;
  handle(envelope: MessageEnvelope<T>): Promise<void>;
}
