import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { type ChannelModel, type ConfirmChannel, connect } from 'amqplib';
import request from 'supertest';
import type { App } from 'supertest/types';
import { setupApp } from '../../src/app.setup';
import { AuthModule } from '../../src/auth/auth.module';
import { DatabaseModule } from '../../src/database/database.module';
import { PrismaService } from '../../src/database/prisma.service';
import { RabbitMqBroker } from '../../src/messaging/adapters/rabbitmq/rabbitmq-broker';
import {
  createEnvelope,
  type MessageEnvelope,
} from '../../src/messaging/message-envelope';
import { MessagingConfig } from '../../src/messaging/messaging.config';
import { MessagingModule } from '../../src/messaging/messaging.module';
import { SagaConfig } from '../../src/service-order/infrastructure/saga/saga.config';
import { WorkshopConfig } from '../../src/service-order/infrastructure/workshop/workshop.config';
import { ServiceOrderModule } from '../../src/service-order/service-order.module';
import { DomainExceptionFilter } from '../../src/shared/http/domain-exception.filter';
import { FakeWorkshopApi, respond } from './fake-workshop-api';
import { getTestBrokerUrl } from './test-broker';

export const CUSTOMER_ID = 'd290f1ee-6c54-4b01-90e6-d701748f0851';
export const VEHICLE_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

type Method = 'get' | 'post' | 'patch' | 'delete';

export const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function eventually<T>(
  check: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 8000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('condição não atingida');
    await wait(50);
  }
}

export class SagaHarness {
  readonly exchange: string;
  readonly queue: string;
  readonly seen: MessageEnvelope[] = [];
  private readonly tap: string;
  private readonly workshop = new FakeWorkshopApi();
  private readonly token = new JwtService().sign(
    { sub: 42, roles: 'admin' },
    { secret: process.env.JWT_ACCESS_SECRET, expiresIn: '1h' },
  );
  private admin?: ChannelModel;
  private channel?: ConfirmChannel;
  private app?: INestApplication<App>;
  readonly prisma = new PrismaService();

  constructor(prefix: string) {
    const id = `${prefix}-${randomUUID().slice(0, 8)}`;
    this.exchange = `${id}.events`;
    this.queue = `${id}.service-order`;
    this.tap = `${id}.tap`;
  }

  private get queues(): string[] {
    return [this.tap, this.queue, `${this.queue}.retry`, `${this.queue}.dlq`];
  }

  get broker(): ConfirmChannel {
    if (!this.channel) throw new Error('harness não iniciado');
    return this.channel;
  }

  async setup(): Promise<void> {
    await this.workshop.start();
    this.workshop.on(
      '/usuarios/7',
      respond(200, { idUsuario: 7, nome: 'Maria' }),
    );
    this.workshop.on(
      `/clientes/${CUSTOMER_ID}`,
      respond(200, {
        clienteId: CUSTOMER_ID,
        nome: 'Ana',
        numDocumento: '11144477735',
        veiculos: [
          {
            veiculoId: VEHICLE_ID,
            placa: 'ABC1D23',
            marca: 'Fiat',
            modelo: 'Uno',
            deletadoEm: null,
          },
        ],
      }),
    );
    this.workshop.on(
      '/pecas/1',
      respond(200, { pecaId: 1, nome: 'Filtro', qtdEstoque: 5, valorUn: 19.9 }),
    );
    this.workshop.on(
      '/servico/1',
      respond(200, { servicoId: 1, descricao: 'Troca de óleo', valor: 100 }),
    );
    this.admin = await connect(getTestBrokerUrl());
    this.channel = await this.admin.createConfirmChannel();
    this.channel.on('error', () => undefined);
    await this.channel.assertExchange(this.exchange, 'topic', {
      durable: true,
    });
    await this.channel.assertQueue(this.tap, { durable: true });
    for (const key of ['service-order.#', 'stock.#']) {
      await this.channel.bindQueue(this.tap, this.exchange, key);
    }
    await this.channel.consume(this.tap, (message) => {
      if (!message) return;
      this.seen.push(JSON.parse(message.content.toString()) as MessageEnvelope);
      this.channel?.ack(message);
    });
    await this.prisma.onModuleInit();
  }

  async start(sagaEnv: NodeJS.ProcessEnv = {}): Promise<void> {
    this.seen.length = 0;
    await this.cleanDatabase();
    const moduleRef = await Test.createTestingModule({
      imports: [
        DatabaseModule,
        AuthModule,
        MessagingModule.forRoot({
          durable: true,
          config: new MessagingConfig({
            MESSAGING_DRIVER: 'rabbitmq',
            RABBITMQ_URL: getTestBrokerUrl(),
            MESSAGING_EXCHANGE: this.exchange,
            MESSAGING_INBOUND_QUEUE: this.queue,
            MESSAGING_MAX_ATTEMPTS: '2',
            MESSAGING_RETRY_DELAY_MS: '200',
            OUTBOX_POLL_INTERVAL_MS: '50',
          }),
        }),
        ServiceOrderModule,
      ],
      providers: [{ provide: APP_FILTER, useClass: DomainExceptionFilter }],
    })
      .overrideProvider(WorkshopConfig)
      .useValue(
        new WorkshopConfig({ WORKSHOP_API_BASE_URL: this.workshop.baseUrl }),
      )
      .overrideProvider(SagaConfig)
      .useValue(
        new SagaConfig({
          SAGA_ENABLED: 'true',
          SAGA_TIMEOUT_CHECK_INTERVAL_MS: '100',
          ...sagaEnv,
        }),
      )
      .compile();
    const app = moduleRef.createNestApplication<INestApplication<App>>({
      logger: false,
    });
    setupApp(app);
    await app.init();
    this.app = app;
    await eventually(() => app.get(RabbitMqBroker).connected || undefined);
  }

  async stop(): Promise<void> {
    await this.app?.close();
    this.app = undefined;
    const cleanup = await this.admin?.createChannel();
    cleanup?.on('error', () => undefined);
    for (const name of this.queues.slice(1)) {
      await cleanup?.purgeQueue(name).catch(() => undefined);
    }
    await cleanup?.close().catch(() => undefined);
    await this.cleanDatabase();
  }

  async teardown(): Promise<void> {
    for (const name of this.queues) {
      await this.channel?.deleteQueue(name).catch(() => undefined);
    }
    await this.channel?.deleteExchange(this.exchange).catch(() => undefined);
    await this.admin?.close();
    await this.prisma.onModuleDestroy();
    await this.workshop.stop();
  }

  api(method: Method, path: string, body?: object) {
    if (!this.app) throw new Error('aplicação não iniciada');
    return request(this.app.getHttpServer())
      [method](`/ordens-servico${path}`)
      .set('authorization', `Bearer ${this.token}`)
      .send(body);
  }

  async open(partQuantity = 2, serviceQuantity = 1): Promise<string> {
    const res = await this.api('post', '', {
      mecanicoId: 7,
      clienteId: CUSTOMER_ID,
      veiculoId: VEHICLE_ID,
    });
    if (res.status !== 201) throw new Error(`abrir OS: ${res.status}`);
    const id = (res.body as { osId: string }).osId;
    await this.api('post', `/${id}/pecas`, {
      pecaId: 1,
      qtd: partQuantity,
    }).expect(201);
    await this.api('post', `/${id}/servicos`, {
      servicoId: 1,
      quantidade: serviceQuantity,
    }).expect(201);
    return id;
  }

  async emit(
    type: string,
    orderId: string,
    extra: object = {},
    envelope?: MessageEnvelope,
  ): Promise<MessageEnvelope> {
    const message =
      envelope ??
      createEnvelope(
        type,
        { orderId, ...extra },
        { sagaId: orderId, correlationId: `corr-${orderId}` },
      );
    this.broker.publish(
      this.exchange,
      type,
      Buffer.from(JSON.stringify(message)),
      { persistent: true },
    );
    await this.broker.waitForConfirms();
    return message;
  }

  processed(messageId: string): Promise<true> {
    return eventually(async () =>
      (await this.prisma.processedMessage.count({ where: { messageId } })) > 0
        ? true
        : undefined,
    );
  }

  received(orderId: string, type: string): Promise<MessageEnvelope> {
    return eventually(() =>
      this.seen.find((e) => e.sagaId === orderId && e.type === type),
    );
  }

  typesFor(orderId: string): string[] {
    return this.seen.filter((e) => e.sagaId === orderId).map((e) => e.type);
  }

  async statusOf(id: string): Promise<string> {
    return ((await this.api('get', `/${id}`)).body as { status: string })
      .status;
  }

  reaches(id: string, status: string): Promise<true> {
    return eventually(async () =>
      (await this.statusOf(id)) === status ? true : undefined,
    );
  }

  private async cleanDatabase(): Promise<void> {
    await this.prisma.serviceOrderSaga.deleteMany();
    await this.prisma.serviceOrderItem.deleteMany();
    await this.prisma.serviceOrderStatusHistory.deleteMany();
    await this.prisma.serviceOrder.deleteMany();
    await this.prisma.outboxMessage.deleteMany();
    await this.prisma.processedMessage.deleteMany();
  }
}
