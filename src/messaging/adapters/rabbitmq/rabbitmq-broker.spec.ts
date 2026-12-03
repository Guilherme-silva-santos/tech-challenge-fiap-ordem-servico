import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import { connect, type ChannelModel, type ConsumeMessage } from 'amqplib';
import { SpanKind, trace } from '@opentelemetry/api';
import {
  createTestMetrics,
  registerTestTracing,
  traceIdOf,
} from '../../../../test/support/telemetry';
import { captureTraceContext } from '../../../observability/trace-context';
import { currentSagaContext } from '../../../saga-context/saga-context';
import { InMemoryProcessedMessageStore } from '../../idempotency/processed-message.store';
import { MessageDispatcher } from '../../message-dispatcher';
import { createEnvelope } from '../../message-envelope';
import { MessagingConfig } from '../../messaging.config';
import { PermanentMessageError } from '../../permanent-message.error';
import { ImmediateTransactionRunner } from '../../transaction/transaction-runner';
import {
  BrokerUnavailableError,
  RabbitMqBroker,
  RabbitMqStatus,
} from './rabbitmq-broker';

jest.mock('amqplib', () => ({ connect: jest.fn() }));

const spans = registerTestTracing();
const tracer = trace.getTracer('test');

type Confirm = (error: unknown) => void;
type Sent = {
  target: string;
  routingKey?: string;
  content: Buffer;
  options: Record<string, unknown>;
};

class FakeChannel extends EventEmitter {
  readonly sent: Sent[] = [];
  readonly acked: ConsumeMessage[] = [];
  readonly nacked: ConsumeMessage[] = [];
  readonly bindings: string[] = [];
  readonly queues: Record<string, unknown> = {};
  confirmWith: (() => unknown) | 'never' = () => null;
  throwOnSend = false;
  closed = false;
  cancelled?: string;
  prefetchCount?: number;
  onMessage?: (message: ConsumeMessage | null) => void;

  assertExchange = jest.fn(() => Promise.resolve());
  assertQueue = jest.fn((name: string, options: unknown) => {
    this.queues[name] = options;
    return Promise.resolve();
  });
  bindQueue = jest.fn((_: string, __: string, key: string) => {
    this.bindings.push(key);
    return Promise.resolve();
  });
  prefetch = jest.fn((count: number) => {
    this.prefetchCount = count;
    return Promise.resolve();
  });
  consume = jest.fn(
    (_: string, onMessage: (message: ConsumeMessage | null) => void) => {
      this.onMessage = onMessage;
      return Promise.resolve({ consumerTag: 'tag-1' });
    },
  );
  cancel = jest.fn((tag: string) => {
    this.cancelled = tag;
    return Promise.resolve();
  });
  close = jest.fn(() => {
    this.closed = true;
    return Promise.resolve();
  });
  ack = jest.fn((message: ConsumeMessage) => this.acked.push(message));
  nack = jest.fn((message: ConsumeMessage) => this.nacked.push(message));

  publish(
    exchange: string,
    routingKey: string,
    content: Buffer,
    options: Record<string, unknown>,
    done: Confirm,
  ) {
    return this.send({ target: exchange, routingKey, content, options }, done);
  }

  sendToQueue(
    queue: string,
    content: Buffer,
    options: Record<string, unknown>,
    done: Confirm,
  ) {
    return this.send({ target: queue, content, options }, done);
  }

  private send(sent: Sent, done: Confirm): boolean {
    if (this.throwOnSend) throw new Error('canal fechado');
    this.sent.push(sent);
    const { confirmWith } = this;
    if (confirmWith !== 'never') queueMicrotask(() => done(confirmWith()));
    return true;
  }
}

class FakeConnection extends EventEmitter {
  setup?: (model: ChannelModel) => Promise<void>;
  close = jest.fn(() => Promise.resolve());
}

function withoutTrace(headers: unknown): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(headers as Record<string, unknown>).filter(
      ([name]) => name !== 'traceparent' && name !== 'tracestate',
    ),
  );
}

const config = new MessagingConfig({
  MESSAGING_DRIVER: 'rabbitmq',
  RABBITMQ_URL: 'amqp://u:p@broker.test',
  MESSAGING_INBOUND_QUEUE: 'svc.events',
  MESSAGING_MAX_ATTEMPTS: '3',
  MESSAGING_RETRY_DELAY_MS: '1000',
  MESSAGING_PUBLISH_TIMEOUT_MS: '100',
  MESSAGING_PREFETCH: '7',
});
const opts = { sagaId: 's', correlationId: 'c' };

function delivery(
  content: unknown,
  headers: Record<string, unknown> = {},
): ConsumeMessage {
  return {
    content: Buffer.isBuffer(content)
      ? content
      : Buffer.from(JSON.stringify(content)),
    fields: {} as ConsumeMessage['fields'],
    properties: {
      headers,
      messageId: 'm',
      contentType: undefined,
    } as unknown as ConsumeMessage['properties'],
  };
}

describe('RabbitMqBroker', () => {
  let connection: FakeConnection;
  let publisher: FakeChannel;
  let consumer: FakeChannel;
  let handle: jest.Mock;
  let broker: RabbitMqBroker;
  let telemetry: ReturnType<typeof createTestMetrics>;
  let logs: Record<'error' | 'warn' | 'log', jest.SpyInstance>;

  const connectBroker = async () => {
    await broker.onApplicationBootstrap();
    await connection.setup?.({
      createConfirmChannel: () => Promise.resolve(publisher),
      createChannel: () => Promise.resolve(consumer),
    } as unknown as ChannelModel);
  };
  const receive = async (message: ConsumeMessage) => {
    consumer.onMessage?.(message);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const forwarded = () =>
    publisher.sent.map(({ target, options }) => ({
      target,
      headers: withoutTrace(options.headers),
    }));

  beforeEach(() => {
    connection = new FakeConnection();
    publisher = new FakeChannel();
    consumer = new FakeChannel();
    jest.mocked(connect).mockImplementation(((
      _: string,
      options: { recovery: { setup: FakeConnection['setup'] } },
    ) => {
      connection.setup = options.recovery.setup;
      return Promise.resolve(connection);
    }) as unknown as typeof connect);
    const runner = new ImmediateTransactionRunner();
    const dispatcher = new MessageDispatcher(
      new InMemoryProcessedMessageStore(runner),
      runner,
    );
    handle = jest.fn().mockResolvedValue(undefined);
    dispatcher.register({ type: 'quote.approved', handle });
    dispatcher.register({ type: 'payment.confirmed', handle });
    telemetry = createTestMetrics();
    broker = new RabbitMqBroker(config, dispatcher, telemetry.metrics);
    spans.reset();
    logs = {
      error: jest.spyOn(Logger.prototype, 'error').mockImplementation(),
      warn: jest.spyOn(Logger.prototype, 'warn').mockImplementation(),
      log: jest.spyOn(Logger.prototype, 'log').mockImplementation(),
    };
  });

  afterEach(() => jest.restoreAllMocks());

  describe('conexão', () => {
    it('cria a topologia e consome a fila', async () => {
      await connectBroker();
      expect(publisher.assertExchange).toHaveBeenCalledWith(
        'workshop.events',
        'topic',
        { durable: true },
      );
      expect(publisher.queues).toEqual({
        'svc.events': { durable: true },
        'svc.events.retry': {
          durable: true,
          arguments: {
            'x-message-ttl': 1000,
            'x-dead-letter-exchange': '',
            'x-dead-letter-routing-key': 'svc.events',
          },
        },
        'svc.events.dlq': { durable: true },
      });
      expect(publisher.bindings).toEqual([
        'quote.approved',
        'payment.confirmed',
      ]);
      expect(consumer.prefetchCount).toBe(7);
      expect(consumer.consume).toHaveBeenCalledTimes(1);
      expect(broker.connected).toBe(true);
      expect(new RabbitMqStatus(broker).isConnected()).toBe(true);
    });

    it('não conecta antes do bootstrap e registra eventos da conexão', async () => {
      expect(broker.connected).toBe(false);
      await connectBroker();
      connection.emit('connect-failed', new Error('recusada'));
      connection.emit('error', new Error('falha'));
      connection.emit('disconnect', new Error('caiu'));
      publisher.emit('error', new Error('canal'));
      consumer.emit('error', new Error('canal'));
      expect(broker.connected).toBe(false);
      expect(logs.warn).toHaveBeenCalledWith('RabbitMQ indisponível: recusada');
      expect(logs.error).toHaveBeenCalledWith(
        'Conexão com o RabbitMQ perdida: caiu',
      );
    });

    it('não consome se estiver desligando', async () => {
      await broker.onApplicationBootstrap();
      await broker.onModuleDestroy();
      await connection.setup?.({
        createConfirmChannel: () => Promise.resolve(publisher),
        createChannel: () => Promise.resolve(consumer),
      } as unknown as ChannelModel);
      expect(consumer.consume).not.toHaveBeenCalled();
    });
  });

  describe('publicação', () => {
    const envelope = createEnvelope('service-order.opened', { a: 1 }, opts);

    it('publica com confirmação e propriedades', async () => {
      await connectBroker();
      await broker.publish('workshop.events', envelope);
      publisher.sent[0].options.headers = withoutTrace(
        publisher.sent[0].options.headers,
      );
      expect(publisher.sent).toEqual([
        {
          target: 'workshop.events',
          routingKey: 'service-order.opened',
          content: Buffer.from(JSON.stringify(envelope)),
          options: {
            persistent: true,
            contentType: 'application/json',
            messageId: envelope.messageId,
            type: envelope.type,
            correlationId: 'c',
            timestamp: Math.floor(Date.parse(envelope.occurredAt) / 1000),
            headers: { sagaId: 's', version: 1 },
          },
        },
      ]);
    });

    it('falha sem conexão', async () => {
      await expect(broker.publish('x', envelope)).rejects.toThrow(
        BrokerUnavailableError,
      );
    });

    it('falha quando o broker recusa', async () => {
      await connectBroker();
      publisher.confirmWith = () => new Error('nack');
      await expect(broker.publish('x', envelope)).rejects.toThrow(
        'mensagem recusada pelo RabbitMQ',
      );
    });

    it('falha quando a confirmação não chega', async () => {
      await connectBroker();
      publisher.confirmWith = 'never';
      await expect(broker.publish('x', envelope)).rejects.toThrow(
        'confirmação do RabbitMQ não recebida',
      );
    });

    it('falha quando o canal lança erro', async () => {
      await connectBroker();
      publisher.throwOnSend = true;
      await expect(broker.publish('x', envelope)).rejects.toThrow(
        'canal fechado',
      );
    });
  });

  describe('consumo', () => {
    const envelope = createEnvelope('quote.approved', {}, opts);

    it('entrega ao handler e confirma', async () => {
      await connectBroker();
      const message = delivery(envelope);
      await receive(message);
      expect(handle).toHaveBeenCalledWith(envelope);
      expect(consumer.acked).toEqual([message]);
      expect(publisher.sent).toHaveLength(0);
    });

    it('ignora entrega nula de cancelamento', async () => {
      await connectBroker();
      consumer.onMessage?.(null);
      expect(handle).not.toHaveBeenCalled();
    });

    it.each([
      [1, undefined],
      [2, 1],
      [1, 'x'],
      [1, -1],
    ])(
      'manda para retry com tentativa %i quando o header é %j',
      async (attempt, header) => {
        await connectBroker();
        handle.mockRejectedValue(new Error('falhou'));
        const message = delivery(
          envelope,
          header === undefined
            ? { 'x-death': [{}] }
            : { 'x-attempt': header, 'x-death': [{}] },
        );
        await receive(message);
        expect(forwarded()).toEqual([
          {
            target: 'svc.events.retry',
            headers: { 'x-attempt': attempt, 'x-failure-reason': 'falhou' },
          },
        ]);
        expect(consumer.acked).toEqual([message]);
      },
    );

    it('manda para a DLQ ao esgotar as tentativas', async () => {
      await connectBroker();
      handle.mockRejectedValue(new Error('x'.repeat(600)));
      await receive(delivery(envelope, { 'x-attempt': 2, sagaId: 's' }));
      expect(forwarded()).toEqual([
        {
          target: 'svc.events.dlq',
          headers: {
            sagaId: 's',
            'x-attempt': 3,
            'x-failure-reason': 'x'.repeat(500),
          },
        },
      ]);
      expect(publisher.sent[0].options).toMatchObject({
        persistent: true,
        messageId: 'm',
      });
      expect(publisher.sent[0].options).not.toHaveProperty('contentType');
    });

    it('manda erro permanente direto para a DLQ', async () => {
      await connectBroker();
      handle.mockRejectedValue(new PermanentMessageError('contrato'));
      await receive(delivery(envelope));
      expect(forwarded()).toEqual([
        {
          target: 'svc.events.dlq',
          headers: { 'x-attempt': 1, 'x-failure-reason': 'contrato' },
        },
      ]);
      expect(handle).toHaveBeenCalledTimes(1);
    });

    it('manda mensagem inválida direto para a DLQ', async () => {
      await connectBroker();
      await receive(delivery(Buffer.from('{')));
      expect(forwarded()).toEqual([
        {
          target: 'svc.events.dlq',
          headers: {
            'x-attempt': 0,
            'x-failure-reason': 'conteúdo não é JSON',
          },
        },
      ]);
      expect(handle).not.toHaveBeenCalled();
    });

    it('devolve à fila quando não consegue reencaminhar', async () => {
      await connectBroker();
      handle.mockRejectedValue(new Error('falhou'));
      publisher.confirmWith = () => new Error('nack');
      const message = delivery(envelope);
      await receive(message);
      expect(consumer.acked).toHaveLength(0);
      expect(consumer.nacked).toEqual([message]);
    });

    it('não quebra se o canal já fechou ao devolver', async () => {
      await connectBroker();
      handle.mockRejectedValue(new Error('falhou'));
      publisher.throwOnSend = true;
      consumer.nack.mockImplementation(() => {
        throw new Error('fechado');
      });
      await expect(receive(delivery(envelope))).resolves.toBeUndefined();
    });
  });

  describe('observabilidade', () => {
    const envelope = createEnvelope('quote.approved', {}, opts);
    const finished = (name: string) =>
      spans.getFinishedSpans().filter((span) => span.name === name);

    it('publica continuando o trace guardado no outbox', async () => {
      await connectBroker();
      let carrier: Record<string, string> | undefined;
      let requestSpan: { traceId: string; spanId: string } | undefined;
      tracer.startActiveSpan('POST /ordens-servico', (span) => {
        carrier = captureTraceContext();
        requestSpan = span.spanContext();
        span.end();
      });
      await broker.publish('workshop.events', envelope, carrier);
      const [producer] = finished('publish quote.approved');
      expect(producer.kind).toBe(SpanKind.PRODUCER);
      expect(producer.spanContext().traceId).toBe(requestSpan?.traceId);
      expect(producer.parentSpanContext?.spanId).toBe(requestSpan?.spanId);
      const { headers } = publisher.sent[0].options as {
        headers: Record<string, unknown>;
      };
      expect(traceIdOf(headers.traceparent)).toBe(requestSpan?.traceId);
      expect(headers).toMatchObject({ sagaId: 's', version: 1 });
      expect(await telemetry.read('messaging.messages.published')).toEqual([
        { attributes: { type: 'quote.approved' }, value: 1 },
      ]);
    });

    it('sem trace guardado usa o contexto ativo e marca erro na falha', async () => {
      await connectBroker();
      publisher.confirmWith = () => new Error('nack');
      await expect(broker.publish('x', envelope)).rejects.toThrow();
      const [producer] = finished('publish quote.approved');
      expect(producer.parentSpanContext).toBeUndefined();
      expect(producer.status).toMatchObject({ code: 2 });
    });

    it('consome dentro do trace de origem, com sagaId no contexto', async () => {
      await connectBroker();
      let origin: string | undefined;
      let carrier: Record<string, string> | undefined;
      tracer.startActiveSpan('origem', (span) => {
        origin = span.spanContext().traceId;
        carrier = captureTraceContext();
        span.end();
      });
      let seenTrace: string | undefined;
      let seenSaga: unknown;
      let sagaAtWarn: unknown;
      logs.warn.mockImplementation(() => {
        sagaAtWarn = currentSagaContext();
      });
      handle.mockImplementation(() => {
        seenTrace = trace.getActiveSpan()?.spanContext().traceId;
        seenSaga = currentSagaContext();
        return Promise.reject(new Error('falhou'));
      });
      const message = delivery(envelope, { ...carrier });
      (message.properties as { type?: string }).type = 'quote.approved';
      await receive(message);
      expect(seenTrace).toBe(origin);
      expect(seenSaga).toEqual(opts);
      const [consumer] = finished('process quote.approved');
      expect(consumer.kind).toBe(SpanKind.CONSUMER);
      expect(consumer.spanContext().traceId).toBe(origin);
      expect(consumer.attributes).toMatchObject({
        'messaging.message.id': envelope.messageId,
        'saga.id': 's',
      });
      expect(consumer.status).toMatchObject({ code: 2, message: 'falhou' });
      const retry = publisher.sent[0].options as {
        headers: Record<string, unknown>;
      };
      expect(traceIdOf(retry.headers.traceparent)).toBe(origin);
      expect(String(retry.headers.traceparent).split('-')[2]).toBe(
        consumer.spanContext().spanId,
      );
      expect(sagaAtWarn).toEqual(opts);
    });

    it('conta mensagens consumidas por resultado', async () => {
      await connectBroker();
      await receive(delivery(envelope));
      await receive(delivery(envelope));
      handle.mockRejectedValue(new Error('x'));
      const other = createEnvelope('payment.confirmed', {}, opts);
      await receive(delivery(other));
      await receive(delivery(other, { 'x-attempt': 2 }));
      await receive(delivery(Buffer.from('{')));
      const points = await telemetry.read('messaging.messages.consumed');
      expect(
        points
          .map(({ attributes, value }) => [
            attributes.type,
            attributes.outcome,
            value,
          ])
          .sort(),
      ).toEqual(
        [
          ['quote.approved', 'processed', 1],
          ['quote.approved', 'duplicate', 1],
          ['payment.confirmed', 'retried', 1],
          ['payment.confirmed', 'dead_lettered', 1],
          ['invalido', 'dead_lettered', 1],
        ].sort(),
      );
    });

    it('usa um nome genérico para mensagem sem tipo', async () => {
      await connectBroker();
      await receive(delivery(Buffer.from('{')));
      expect(finished('process desconhecido')).toHaveLength(1);
    });
  });

  describe('desligamento', () => {
    it('cancela, espera o que está em andamento e fecha canais antes da conexão', async () => {
      await connectBroker();
      const order: string[] = [];
      let finish: () => void = () => undefined;
      handle.mockImplementation(
        () => new Promise<void>((resolve) => (finish = resolve)),
      );
      consumer.ack.mockImplementation(() => order.push('ack'));
      consumer.close.mockImplementation(() => {
        order.push('consumer');
        return Promise.resolve();
      });
      publisher.close.mockImplementation(() => {
        order.push('publisher');
        return Promise.resolve();
      });
      connection.close.mockImplementation(() => {
        order.push('connection');
        return Promise.resolve();
      });
      consumer.onMessage?.(
        delivery(createEnvelope('quote.approved', {}, opts)),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      const stopping = broker.onModuleDestroy();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(consumer.cancelled).toBe('tag-1');
      expect(order).toEqual([]);
      finish();
      await stopping;
      expect(order).toEqual(['ack', 'consumer', 'publisher', 'connection']);
      expect(broker.connected).toBe(false);
    });

    it('desliga sem ter conectado', async () => {
      await expect(broker.onModuleDestroy()).resolves.toBeUndefined();
    });
  });
});
