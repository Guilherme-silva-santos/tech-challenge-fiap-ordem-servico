import type { TraceCarrier } from '../observability/trace-context';
import type { MessageEnvelope } from './message-envelope';

export abstract class MessagePublisher {
  abstract publish(
    destination: string,
    envelope: MessageEnvelope,
    traceContext?: TraceCarrier,
  ): Promise<void>;
}
