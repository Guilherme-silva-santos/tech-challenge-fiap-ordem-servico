import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { type ChannelModel, connect, type GetMessage } from 'amqplib';
import { DatabaseModule } from '../src/database/database.module';
import { PrismaService } from '../src/database/prisma.service';
import { MessagingHealthIndicator } from '../src/health/messaging.health';
import { HealthModule } from '../src/health/health.module';
import { RabbitMqBroker } from '../src/messaging/adapters/rabbitmq/rabbitmq-broker';
import {
  createEnvelope,
  type MessageEnvelope,
} from '../src/messaging/message-envelope';
import type { MessageHandler } from '../src/messaging/message-handler';
import { MessagingConfig } from '../src/messaging/messaging.config';
import { MessagingModule } from '../src/messaging/messaging.module';
import { OutboxStore } from '../src/messaging/outbox/outbox.store';
import { getTestBrokerUrl } from './support/test-broker';
import { registerTestTracing, traceIdOf } from './support/telemetry';
import { trace } from '@opentelemetry/api';

const spans = registerTestTracing();

type Behavior = (attempt: number) => Promise<void>;

const handled: { envelope: MessageEnvelope; attempt: number }[] = [];
let behavior: Behavior = () => Promise.resolve();

@Injectable()
class WorkHandler implements MessageHandler {
  readonly type = 'work.requested';

  constructor(private readonly outbox: OutboxStore) {}

  async handle(envelope: MessageEnvelope): Promise<void> {
    const attempt =
      handled.filter((h) => h.envelope.messageId === envelope.messageId)
        .length + 1;
    handled.push({ envelope, attempt });
    await this.outbox.add(
      'nowhere',
      createEnvelope('work.side-effect', {}, envelope),
    );
    await behavior(attempt);
  }
}

const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function eventually<T>(
  check: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 8000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error('condição não atingida');
    await wait(50);
  }
}

describe('mensageria com RabbitMQ e Postgres (e2e)', () => {
  const prefix = `e2e-${randomUUID().slice(0, 8)}`;
  const exchange = `${prefix}.events`;
  const queue = `${prefix}.service-order`;
  const tap = `${prefix}.tap`;
  const env = {
    MESSAGING_DRIVER: 'rabbitmq',
    RABBITMQ_URL: getTestBrokerUrl(),
    MESSAGING_EXCHANGE: exchange,
    MESSAGING_INBOUND_QUEUE: queue,
    MESSAGING_MAX_ATTEMPTS: '3',
    MESSAGING_RETRY_DELAY_MS: '200',
    OUTBOX_POLL_INTERVAL_MS: '50',
  };
  let admin: ChannelModel;
  let prisma: PrismaService;
  const apps: TestingModule[] = [];

  const start = async (overrides: NodeJS.ProcessEnv = {}) => {
    const config = new MessagingConfig({ ...env, ...overrides });
    const moduleRef = await Test.createTestingModule({
      imports: [
        DatabaseModule,
        MessagingModule.forRoot({ durable: true, config }),
        MessagingModule.forFeature([WorkHandler]),
        HealthModule,
      ],
    }).compile();
    moduleRef.useLogger(false);
    await moduleRef.init();
    apps.push(moduleRef);
    return moduleRef;
  };
  const connected = (moduleRef: TestingModule) =>
    eventually(() => moduleRef.get(RabbitMqBroker).connected);
  const sendRaw = async (content: Buffer | MessageEnvelope, type?: string) => {
    const channel = await admin.createConfirmChannel();
    const body = Buffer.isBuffer(content)
      ? content
      : Buffer.from(JSON.stringify(content));
    channel.publish(exchange, type ?? 'work.requested', body, {
      persistent: true,
    });
    await channel.waitForConfirms();
    await channel.close();
  };
  const take = async (name: string) => {
    const channel = await admin.createChannel();
    const message = await eventually(async () => {
      const got = await channel.get(name, { noAck: true });
      return got === false ? undefined : got;
    });
    await channel.close();
    return message;
  };
  const queueSize = async (name: string) => {
    const channel = await admin.createChannel();
    const { messageCount } = await channel.checkQueue(name);
    await channel.close();
    return messageCount;
  };
  const work = () =>
    createEnvelope(
      'work.requested',
      { n: 1 },
      {
        sagaId: randomUUID(),
        correlationId: randomUUID(),
      },
    );
  const cleanDatabase = async () => {
    await prisma.outboxMessage.deleteMany();
    await prisma.processedMessage.deleteMany();
  };

  beforeAll(async () => {
    admin = await connect(getTestBrokerUrl());
    const channel = await admin.createChannel();
    await channel.assertExchange(exchange, 'topic', { durable: true });
    await channel.assertQueue(tap, { durable: true });
    await channel.bindQueue(tap, exchange, 'published.#');
    await channel.close();
    prisma = new PrismaService();
    await prisma.onModuleInit();
  });

  beforeEach(async () => {
    handled.length = 0;
    behavior = () => Promise.resolve();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    await cleanDatabase();
  });

  afterEach(async () => {
    while (apps.length) await apps.pop()?.close();
    const channel = await admin.createChannel();
    for (const name of [tap, queue, `${queue}.retry`, `${queue}.dlq`]) {
      await channel.purgeQueue(name).catch(() => undefined);
    }
    await channel.close().catch(() => undefined);
    await cleanDatabase();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    const channel = await admin.createChannel();
    for (const name of [tap, queue, `${queue}.retry`, `${queue}.dlq`]) {
      await channel.deleteQueue(name);
    }
    await channel.deleteExchange(exchange);
    await admin.close();
    await prisma.onModuleDestroy();
  });

  it('publica o outbox em ordem, com propriedades, e marca como publicado', async () => {
    const app = await start();
    await connected(app);
    const outbox = app.get(OutboxStore);
    const envelopes = ['a', 'b', 'c'].map((step) =>
      createEnvelope(
        `published.${step}`,
        { step },
        {
          sagaId: 'saga',
          correlationId: 'corr',
        },
      ),
    );
    for (const envelope of envelopes) await outbox.add(exchange, envelope);

    const received: GetMessage[] = [];
    for (let i = 0; i < 3; i += 1) received.push(await take(tap));
    expect(
      received.map((m) => JSON.parse(m.content.toString()) as unknown),
    ).toEqual(envelopes);
    expect(received[0].properties).toMatchObject({
      messageId: envelopes[0].messageId,
      type: 'published.a',
      contentType: 'application/json',
      deliveryMode: 2,
      correlationId: 'corr',
      headers: { sagaId: 'saga', version: 1 },
    });
    await eventually(
      async () =>
        (await prisma.outboxMessage.count({ where: { publishedAt: null } })) ===
        0,
    );
  });

  it('o trace da requisição atravessa o outbox, a fila e o consumidor', async () => {
    const app = await start();
    await connected(app);
    spans.reset();
    const outbox = app.get(OutboxStore);
    let traceId = '';
    await trace
      .getTracer('e2e')
      .startActiveSpan('POST /ordens-servico', async (span) => {
        traceId = span.spanContext().traceId;
        await outbox.add(
          exchange,
          createEnvelope(
            'published.traced',
            {},
            { sagaId: 's', correlationId: 'c' },
          ),
        );
        await outbox.add(exchange, work());
        span.end();
      });
    const stored = await prisma.outboxMessage.findFirstOrThrow({
      where: { type: 'published.traced' },
    });
    expect(
      traceIdOf((stored.traceContext as { traceparent?: string }).traceparent),
    ).toBe(traceId);
    const published = await take(tap);
    expect(traceIdOf(published.properties.headers?.traceparent)).toBe(traceId);
    await eventually(() => (handled.length === 1 ? true : undefined));
    const consumer = await eventually(() =>
      spans.getFinishedSpans().find((s) => s.name === 'process work.requested'),
    );
    expect(consumer.spanContext().traceId).toBe(traceId);
  });

  it('com duas réplicas publica cada mensagem uma vez e na ordem', async () => {
    const first = await start();
    const second = await start();
    await Promise.all([connected(first), connected(second)]);
    const total = 120;
    const outbox = first.get(OutboxStore);
    for (let i = 0; i < total; i += 1) {
      await outbox.add(
        exchange,
        createEnvelope(
          'published.seq',
          { i },
          {
            sagaId: 's',
            correlationId: 'c',
          },
        ),
      );
    }
    const received: number[] = [];
    for (let i = 0; i < total; i += 1) {
      const message = await take(tap);
      received.push(
        (JSON.parse(message.content.toString()) as { payload: { i: number } })
          .payload.i,
      );
    }
    expect(received).toEqual(Array.from({ length: total }, (_, i) => i));
    await wait(300);
    expect(await queueSize(tap)).toBe(0);
  });

  it('consome, grava na mesma transação e ignora duplicata', async () => {
    const app = await start();
    await connected(app);
    const envelope = work();
    await sendRaw(envelope);
    await sendRaw(envelope);
    await eventually(async () =>
      (await prisma.processedMessage.count()) === 1 ? true : undefined,
    );
    await wait(300);
    expect(handled).toHaveLength(1);
    expect(
      await prisma.outboxMessage.count({ where: { type: 'work.side-effect' } }),
    ).toBe(1);
    expect(await queueSize(queue)).toBe(0);
  });

  it('tenta de novo após falha e desfaz o que a tentativa falha gravou', async () => {
    behavior = (attempt) =>
      attempt < 3 ? Promise.reject(new Error('instável')) : Promise.resolve();
    const app = await start();
    await connected(app);
    const startedAt = Date.now();
    await sendRaw(work());
    await eventually(() => (handled.length === 3 ? true : undefined));
    await eventually(async () =>
      (await prisma.processedMessage.count()) === 1 ? true : undefined,
    );
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(400);
    expect(
      await prisma.outboxMessage.count({ where: { type: 'work.side-effect' } }),
    ).toBe(1);
    expect(await queueSize(`${queue}.dlq`)).toBe(0);
  });

  it('envia para a DLQ após esgotar as tentativas, sem gravar nada', async () => {
    behavior = () => Promise.reject(new Error('sempre falha'));
    const app = await start();
    await connected(app);
    const envelope = work();
    await sendRaw(envelope);
    const dead = await take(`${queue}.dlq`);
    expect(JSON.parse(dead.content.toString())).toEqual(envelope);
    expect(dead.properties.headers).toMatchObject({
      'x-attempt': 3,
      'x-failure-reason': 'sempre falha',
    });
    expect(handled).toHaveLength(3);
    expect(await prisma.processedMessage.count()).toBe(0);
    expect(await prisma.outboxMessage.count()).toBe(0);
  });

  it.each([
    ['JSON inválido', Buffer.from('{')],
    ['envelope incompleto', Buffer.from(JSON.stringify({ type: 'x' }))],
  ])('manda %s direto para a DLQ', async (_, content) => {
    const app = await start();
    await connected(app);
    await sendRaw(content);
    const dead = await take(`${queue}.dlq`);
    expect(dead.content).toEqual(content);
    expect(dead.properties.headers).toMatchObject({ 'x-attempt': 0 });
    expect(handled).toHaveLength(0);
  });

  it('não recebe eventos sem handler registrado', async () => {
    const app = await start();
    await connected(app);
    await sendRaw(work(), 'other.event');
    await wait(300);
    expect(await queueSize(queue)).toBe(0);
    expect(handled).toHaveLength(0);
  });

  it('espera o handler em andamento antes de desligar', async () => {
    behavior = () => wait(400);
    const app = await start();
    await connected(app);
    await sendRaw(work());
    await eventually(() => (handled.length === 1 ? true : undefined));
    await apps.pop()?.close();
    expect(await prisma.processedMessage.count()).toBe(1);
    expect(await queueSize(queue)).toBe(0);
  });

  it('sobe sem o broker, guarda o outbox e informa no health', async () => {
    const app = await start({ RABBITMQ_URL: 'amqp://u:p@127.0.0.1:1' });
    await app.get(OutboxStore).add(
      exchange,
      createEnvelope(
        'published.x',
        {},
        {
          sagaId: 's',
          correlationId: 'c',
        },
      ),
    );
    await wait(300);
    expect(
      await prisma.outboxMessage.count({ where: { publishedAt: null } }),
    ).toBe(1);
    expect(app.get(MessagingHealthIndicator).check()).toEqual({
      messaging: { status: 'up', driver: 'rabbitmq', connected: false },
    });
    await apps.pop()?.close();

    const recovered = await start();
    await connected(recovered);
    expect(await take(tap)).toBeDefined();
  });
});
