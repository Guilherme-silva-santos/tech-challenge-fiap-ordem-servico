import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  type Channel,
  type ChannelModel,
  type ConfirmChannel,
  connect,
  type ConsumeMessage,
  type Options,
  type RecoveringChannelModel,
} from 'amqplib';
import {
  context,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import { AppMetrics } from '../../../observability/app-metrics';
import {
  captureTraceContext,
  contextFrom,
  type TraceCarrier,
} from '../../../observability/trace-context';
import { runInSagaContext } from '../../../saga-context/saga-context';
import { errorMessage } from '../../error-message';
import { MessageDispatcher } from '../../message-dispatcher';
import { type MessageEnvelope, parseEnvelope } from '../../message-envelope';
import { MessagePublisher } from '../../message-publisher';
import { MessagingConfig } from '../../messaging.config';
import { MessagingStatus } from '../../messaging-status';
import { PermanentMessageError } from '../../permanent-message.error';

export const ATTEMPT_HEADER = 'x-attempt';
export const FAILURE_HEADER = 'x-failure-reason';

export class BrokerUnavailableError extends Error {
  constructor() {
    super('RabbitMQ indisponível');
  }
}

type Topology = { queue: string; retryQueue: string; deadLetterQueue: string };

const tracer = trace.getTracer('service-order-service');

@Injectable()
export class RabbitMqBroker
  extends MessagePublisher
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(RabbitMqBroker.name);
  private readonly topology: Topology;
  private readonly inFlight = new Set<Promise<void>>();
  private connection?: RecoveringChannelModel;
  private publisher?: ConfirmChannel;
  private consumer?: Channel;
  private consumerTag?: string;
  private stopping = false;

  constructor(
    private readonly config: MessagingConfig,
    private readonly dispatcher: MessageDispatcher,
    private readonly metrics: AppMetrics,
  ) {
    super();
    const queue = config.inboundQueue;
    this.topology = {
      queue,
      retryQueue: `${queue}.retry`,
      deadLetterQueue: `${queue}.dlq`,
    };
  }

  get connected(): boolean {
    return this.publisher !== undefined;
  }

  async onApplicationBootstrap(): Promise<void> {
    this.connection = await connect(this.config.rabbitmqUrl, {
      recovery: {
        initialDelay: 500,
        maxDelay: 30_000,
        waitForConnect: false,
        setup: (model: ChannelModel) => this.setup(model),
      },
    });
    this.connection.on('disconnect', (error: Error) => {
      this.publisher = undefined;
      this.consumer = undefined;
      this.logger.error(`Conexão com o RabbitMQ perdida: ${error.message}`);
    });
    this.connection.on('connect-failed', (error: Error) =>
      this.logger.warn(`RabbitMQ indisponível: ${error.message}`),
    );
    this.connection.on('error', (error: Error) =>
      this.logger.error(`Erro no RabbitMQ: ${error.message}`),
    );
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    if (this.consumer && this.consumerTag) {
      await this.consumer.cancel(this.consumerTag).catch(() => undefined);
    }
    await Promise.allSettled([...this.inFlight]);
    await this.consumer?.close().catch(() => undefined);
    await this.publisher?.close().catch(() => undefined);
    await this.connection?.close().catch(() => undefined);
    this.publisher = undefined;
    this.consumer = undefined;
  }

  publish(
    destination: string,
    envelope: MessageEnvelope,
    traceContext?: TraceCarrier,
  ): Promise<void> {
    const parent = traceContext ? contextFrom(traceContext) : context.active();
    return tracer.startActiveSpan(
      `publish ${envelope.type}`,
      {
        kind: SpanKind.PRODUCER,
        attributes: {
          'messaging.system': 'rabbitmq',
          'messaging.operation.type': 'send',
          'messaging.destination.name': destination,
          'messaging.rabbitmq.destination.routing_key': envelope.type,
          'messaging.message.id': envelope.messageId,
          'saga.id': envelope.sagaId,
        },
      },
      parent,
      async (span) => {
        try {
          await this.confirm((channel, done) =>
            channel.publish(
              destination,
              envelope.type,
              Buffer.from(JSON.stringify(envelope)),
              this.properties(envelope),
              done,
            ),
          );
          this.metrics.messagePublished(envelope.type);
        } catch (error) {
          markFailed(span, error);
          throw error;
        } finally {
          span.end();
        }
      },
    );
  }

  private async setup(model: ChannelModel): Promise<void> {
    const { queue, retryQueue, deadLetterQueue } = this.topology;
    const publisher = await model.createConfirmChannel();
    publisher.on('error', (error: Error) =>
      this.logger.error(`Canal de publicação: ${error.message}`),
    );
    await publisher.assertExchange(this.config.exchange, 'topic', {
      durable: true,
    });
    await publisher.assertQueue(queue, { durable: true });
    await publisher.assertQueue(retryQueue, {
      durable: true,
      arguments: {
        'x-message-ttl': this.config.retryDelayMs,
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': queue,
      },
    });
    await publisher.assertQueue(deadLetterQueue, { durable: true });
    for (const type of this.dispatcher.types()) {
      await publisher.bindQueue(queue, this.config.exchange, type);
    }

    const consumer = await model.createChannel();
    consumer.on('error', (error: Error) =>
      this.logger.error(`Canal de consumo: ${error.message}`),
    );
    await consumer.prefetch(this.config.prefetch);
    this.publisher = publisher;
    this.consumer = consumer;
    if (this.stopping) return;
    const { consumerTag } = await consumer.consume(queue, (message) => {
      if (message) this.track(this.receive(consumer, message));
    });
    this.consumerTag = consumerTag;
    this.logger.log('Conectado ao RabbitMQ');
  }

  private track(work: Promise<void>): void {
    this.inFlight.add(work);
    void work.finally(() => this.inFlight.delete(work));
  }

  private async receive(
    channel: Channel,
    message: ConsumeMessage,
  ): Promise<void> {
    try {
      await this.process(message);
      channel.ack(message);
    } catch (error) {
      this.logger.error(
        `Mensagem não reencaminhada; volta para a fila: ${errorMessage(error)}`,
      );
      try {
        channel.nack(message, false, true);
      } catch {
        return;
      }
    }
  }

  private process(message: ConsumeMessage): Promise<void> {
    const declared: unknown = message.properties.type;
    const type = typeof declared === 'string' ? declared : 'desconhecido';
    return tracer.startActiveSpan(
      `process ${type}`,
      {
        kind: SpanKind.CONSUMER,
        attributes: {
          'messaging.system': 'rabbitmq',
          'messaging.operation.type': 'process',
          'messaging.destination.name': this.topology.queue,
          'messaging.rabbitmq.destination.routing_key': type,
        },
      },
      contextFrom(message.properties.headers),
      async (span) => {
        try {
          await this.handleDelivery(message, span);
        } catch (error) {
          markFailed(span, error);
          throw error;
        } finally {
          span.end();
        }
      },
    );
  }

  private async handleDelivery(
    message: ConsumeMessage,
    span: Span,
  ): Promise<void> {
    let envelope: MessageEnvelope;
    try {
      envelope = parseEnvelope(message.content);
    } catch (error) {
      const reason = errorMessage(error);
      markFailed(span, error);
      this.logger.error(`Mensagem inválida enviada para a DLQ: ${reason}`);
      this.metrics.messageConsumed('invalido', 'dead_lettered');
      return this.forward(this.topology.deadLetterQueue, message, 0, reason);
    }
    span.setAttributes({
      'messaging.message.id': envelope.messageId,
      'saga.id': envelope.sagaId,
    });
    const { sagaId, correlationId } = envelope;
    return runInSagaContext({ sagaId, correlationId }, () =>
      this.dispatchOrForward(envelope, message, span),
    );
  }

  private async dispatchOrForward(
    envelope: MessageEnvelope,
    message: ConsumeMessage,
    span: Span,
  ): Promise<void> {
    try {
      const outcome = await this.dispatcher.dispatch(envelope);
      this.metrics.messageConsumed(envelope.type, outcome);
    } catch (error) {
      markFailed(span, error);
      const reason = errorMessage(error);
      const attempt = attemptOf(message) + 1;
      const permanent = error instanceof PermanentMessageError;
      if (permanent || attempt >= this.config.maxAttempts) {
        this.logger.error(
          permanent
            ? `Mensagem ${envelope.messageId} (${envelope.type}) recusada e enviada para a DLQ: ${reason}`
            : `Mensagem ${envelope.messageId} (${envelope.type}) enviada para a DLQ após ${attempt} tentativas: ${reason}`,
        );
        this.metrics.messageConsumed(envelope.type, 'dead_lettered');
        return this.forward(
          this.topology.deadLetterQueue,
          message,
          attempt,
          reason,
        );
      }
      this.logger.warn(
        `Mensagem ${envelope.messageId} (${envelope.type}) falhou na tentativa ${attempt}: ${reason}`,
      );
      this.metrics.messageConsumed(envelope.type, 'retried');
      return this.forward(this.topology.retryQueue, message, attempt, reason);
    }
  }

  private forward(
    queue: string,
    message: ConsumeMessage,
    attempt: number,
    reason: string,
  ): Promise<void> {
    const headers: Record<string, unknown> = {
      ...(message.properties.headers ?? {}),
      [ATTEMPT_HEADER]: attempt,
      [FAILURE_HEADER]: reason.slice(0, 500),
      ...captureTraceContext(),
    };
    delete headers['x-death'];
    return this.confirm((channel, done) =>
      channel.sendToQueue(
        queue,
        message.content,
        {
          ...withoutUndefined(message.properties),
          persistent: true,
          headers,
        },
        done,
      ),
    );
  }

  private confirm(
    send: (channel: ConfirmChannel, done: (error: unknown) => void) => void,
  ): Promise<void> {
    const channel = this.publisher;
    if (!channel) return Promise.reject(new BrokerUnavailableError());
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('confirmação do RabbitMQ não recebida')),
        this.config.publishTimeoutMs,
      );
      try {
        send(channel, (error) => {
          clearTimeout(timer);
          if (error) reject(new Error('mensagem recusada pelo RabbitMQ'));
          else resolve();
        });
      } catch (error) {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new BrokerUnavailableError());
      }
    });
  }

  private properties(envelope: MessageEnvelope): Options.Publish {
    return {
      persistent: true,
      contentType: 'application/json',
      messageId: envelope.messageId,
      type: envelope.type,
      correlationId: envelope.correlationId,
      timestamp: Math.floor(Date.parse(envelope.occurredAt) / 1000),
      headers: {
        sagaId: envelope.sagaId,
        version: envelope.version,
        ...captureTraceContext(),
      },
    };
  }
}

@Injectable()
export class RabbitMqStatus extends MessagingStatus {
  constructor(private readonly broker: RabbitMqBroker) {
    super();
  }

  isConnected(): boolean {
    return this.broker.connected;
  }
}

function attemptOf(message: ConsumeMessage): number {
  const value: unknown = message.properties.headers?.[ATTEMPT_HEADER];
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : 0;
}

function withoutUndefined(
  properties: ConsumeMessage['properties'],
): Options.Publish {
  return Object.fromEntries(
    Object.entries(properties).filter(([, value]) => value !== undefined),
  );
}

function markFailed(span: Span, error: unknown): void {
  span.recordException(error instanceof Error ? error : String(error));
  span.setStatus({ code: SpanStatusCode.ERROR, message: errorMessage(error) });
}
