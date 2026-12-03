import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { type ChannelModel, type ConfirmChannel, connect } from 'amqplib';
import request from 'supertest';
import type { App } from 'supertest/types';
import { setupApp } from '../src/app.setup';
import { AuthModule } from '../src/auth/auth.module';
import { DatabaseModule } from '../src/database/database.module';
import { PrismaService } from '../src/database/prisma.service';
import { RabbitMqBroker } from '../src/messaging/adapters/rabbitmq/rabbitmq-broker';
import {
  createEnvelope,
  type MessageEnvelope,
} from '../src/messaging/message-envelope';
import { MessagingConfig } from '../src/messaging/messaging.config';
import { MessagingModule } from '../src/messaging/messaging.module';
import { DomainExceptionFilter } from '../src/shared/http/domain-exception.filter';
import { SagaConfig } from '../src/service-order/infrastructure/saga/saga.config';
import { WorkshopConfig } from '../src/service-order/infrastructure/workshop/workshop.config';
import { ServiceOrderModule } from '../src/service-order/service-order.module';
import { FakeWorkshopApi, respond } from './support/fake-workshop-api';
import { getTestBrokerUrl } from './support/test-broker';

const clienteId = 'd290f1ee-6c54-4b01-90e6-d701748f0851';
const veiculoId = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function eventually<T>(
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

jest.setTimeout(30_000);

describe('saga coreografada (e2e)', () => {
  const prefix = `saga-${randomUUID().slice(0, 8)}`;
  const exchange = `${prefix}.events`;
  const queue = `${prefix}.service-order`;
  const tap = `${prefix}.tap`;
  const queues = [tap, queue, `${queue}.retry`, `${queue}.dlq`];
  const workshop = new FakeWorkshopApi();
  const token = new JwtService().sign(
    { sub: 42, roles: 'admin' },
    { secret: process.env.JWT_ACCESS_SECRET, expiresIn: '5m' },
  );
  let admin: ChannelModel;
  let channel: ConfirmChannel;
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const seen: MessageEnvelope[] = [];

  const start = async (sagaEnv: NodeJS.ProcessEnv = {}) => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        DatabaseModule,
        AuthModule,
        MessagingModule.forRoot({
          durable: true,
          config: new MessagingConfig({
            MESSAGING_DRIVER: 'rabbitmq',
            RABBITMQ_URL: getTestBrokerUrl(),
            MESSAGING_EXCHANGE: exchange,
            MESSAGING_INBOUND_QUEUE: queue,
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
      .useValue(new WorkshopConfig({ WORKSHOP_API_BASE_URL: workshop.baseUrl }))
      .overrideProvider(SagaConfig)
      .useValue(
        new SagaConfig({
          SAGA_ENABLED: 'true',
          SAGA_TIMEOUT_CHECK_INTERVAL_MS: '100',
          ...sagaEnv,
        }),
      )
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    setupApp(app);
    await app.init();
    await eventually(() => app.get(RabbitMqBroker).connected || undefined);
  };
  const api = (
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    body?: object,
  ) =>
    request(app.getHttpServer())
      [method](`/ordens-servico${path}`)
      .set('authorization', `Bearer ${token}`)
      .send(body);
  const open = async () => {
    const res = await api('post', '', { mecanicoId: 7, clienteId, veiculoId });
    expect(res.status).toBe(201);
    const id = (res.body as { osId: string }).osId;
    await api('post', `/${id}/pecas`, { pecaId: 1, qtd: 2 }).expect(201);
    await api('post', `/${id}/servicos`, {
      servicoId: 1,
      quantidade: 1,
    }).expect(201);
    return id;
  };
  const emit = async (
    type: string,
    orderId: string,
    extra: object = {},
    envelope?: MessageEnvelope,
  ) => {
    const message =
      envelope ??
      createEnvelope(
        type,
        { orderId, ...extra },
        {
          sagaId: orderId,
          correlationId: `corr-${orderId}`,
        },
      );
    channel.publish(exchange, type, Buffer.from(JSON.stringify(message)), {
      persistent: true,
    });
    await (
      channel as unknown as { waitForConfirms(): Promise<void> }
    ).waitForConfirms?.();
    return message;
  };
  const received = (orderId: string, type: string) =>
    eventually(() => seen.find((e) => e.sagaId === orderId && e.type === type));
  const typesFor = (orderId: string) =>
    seen.filter((e) => e.sagaId === orderId).map((e) => e.type);
  const statusOf = async (id: string) =>
    ((await api('get', `/${id}`)).body as { status: string }).status;
  const reaches = (id: string, status: string) =>
    eventually(async () =>
      (await statusOf(id)) === status ? true : undefined,
    );
  const cleanDatabase = async () => {
    await prisma.serviceOrderSaga.deleteMany();
    await prisma.serviceOrderItem.deleteMany();
    await prisma.serviceOrderStatusHistory.deleteMany();
    await prisma.serviceOrder.deleteMany();
    await prisma.outboxMessage.deleteMany();
    await prisma.processedMessage.deleteMany();
  };

  beforeAll(async () => {
    await workshop.start();
    workshop.on('/usuarios/7', respond(200, { idUsuario: 7, nome: 'Maria' }));
    workshop.on(
      `/clientes/${clienteId}`,
      respond(200, {
        clienteId,
        nome: 'Ana',
        numDocumento: '11144477735',
        veiculos: [
          {
            veiculoId,
            placa: 'ABC1D23',
            marca: 'Fiat',
            modelo: 'Uno',
            deletadoEm: null,
          },
        ],
      }),
    );
    workshop.on(
      '/pecas/1',
      respond(200, { pecaId: 1, nome: 'Filtro', qtdEstoque: 5, valorUn: 19.9 }),
    );
    workshop.on(
      '/servico/1',
      respond(200, { servicoId: 1, descricao: 'Troca', valor: 100 }),
    );
    admin = await connect(getTestBrokerUrl());
    channel = await admin.createConfirmChannel();
    channel.on('error', () => undefined);
    await channel.assertExchange(exchange, 'topic', { durable: true });
    await channel.assertQueue(tap, { durable: true });
    for (const key of ['service-order.#', 'stock.#']) {
      await channel.bindQueue(tap, exchange, key);
    }
    await channel.consume(tap, (message) => {
      if (!message) return;
      seen.push(JSON.parse(message.content.toString()) as MessageEnvelope);
      channel.ack(message);
    });
    prisma = new PrismaService();
    await prisma.onModuleInit();
  });

  beforeEach(async () => {
    seen.length = 0;
    await cleanDatabase();
  });

  afterEach(async () => {
    await app?.close();
    const cleanup = await admin.createChannel();
    cleanup.on('error', () => undefined);
    for (const name of queues.slice(1)) {
      await cleanup.purgeQueue(name).catch(() => undefined);
    }
    await cleanup.close().catch(() => undefined);
    await cleanDatabase();
  });

  afterAll(async () => {
    for (const name of queues)
      await channel.deleteQueue(name).catch(() => undefined);
    await channel.deleteExchange(exchange);
    await admin.close();
    await prisma.onModuleDestroy();
    await workshop.stop();
  });

  it('caminho feliz: diagnóstico, orçamento, pagamento, execução e entrega', async () => {
    await start();
    const id = await open();
    const opened = await received(id, 'service-order.opened');
    expect(opened.payload).toEqual({
      orderId: id,
      mechanicId: 7,
      customerId: clienteId,
      vehicleId: veiculoId,
    });

    await emit('diagnosis.started', id);
    await reaches(id, 'em_diagnostico');
    await emit('diagnosis.completed', id);
    await reaches(id, 'aguardando_aprovacao');
    const quote = await received(id, 'service-order.quote-requested');
    expect(quote.payload).toMatchObject({ total: '139.80', currency: 'BRL' });
    expect(quote.correlationId).toBe(`corr-${id}`);
    await received(id, 'stock.reservation-requested');
    await api('post', `/${id}/pecas`, { pecaId: 1, qtd: 1 }).expect(400);

    await emit('quote.sent', id, { quoteId: 'q1' });
    await emit('quote.approved', id, { quoteId: 'q1' });
    await emit('payment.confirmed', id, { paymentId: 'p1', amount: '139.80' });
    await reaches(id, 'em_execucao');
    await emit('execution.completed', id);
    await reaches(id, 'finalizada');
    await api('patch', `/${id}/status`, { status: 'entregue' }).expect(200);

    const { historicoStatus } = (await api('get', `/${id}`)).body as {
      historicoStatus: { statusNovo: string; usuarioId: number | null }[];
    };
    expect(
      historicoStatus.map(({ statusNovo, usuarioId }) => [
        statusNovo,
        usuarioId,
      ]),
    ).toEqual([
      ['recebida', 42],
      ['em_diagnostico', null],
      ['aguardando_aprovacao', null],
      ['em_execucao', null],
      ['finalizada', null],
      ['entregue', 42],
    ]);
    expect(
      await prisma.serviceOrderSaga.findUnique({ where: { orderId: id } }),
    ).toMatchObject({ step: 'COMPLETED', deadlineAt: null });
  });

  it('com a saga ativa, status e aprovação manuais são recusados', async () => {
    await start();
    const id = await open();
    const res = await api('patch', `/${id}/status`, {
      status: 'em_diagnostico',
    }).expect(409);
    expect(res.body).toMatchObject({
      error: 'SagaControlledTransitionException',
    });
    await api('post', `/${id}/aprovar-orcamento`).expect(409);
  });

  it('pagamento recusado cancela e libera o estoque', async () => {
    await start();
    const id = await open();
    await emit('diagnosis.completed', id);
    await reaches(id, 'aguardando_aprovacao');
    await emit('quote.sent', id);
    await emit('quote.approved', id);
    await emit('payment.failed', id, { reason: 'cartão recusado' });
    await reaches(id, 'cancelada');
    const cancelled = await received(id, 'service-order.cancelled');
    expect(cancelled.payload).toEqual({
      orderId: id,
      reason: 'Falha no pagamento: cartão recusado',
      refundRequired: false,
    });
    const release = await received(id, 'stock.release-requested');
    expect(release.payload).toEqual({
      orderId: id,
      items: [{ type: 'PART', catalogItemId: 1, quantity: 2 }],
    });
  });

  it('cliente sem resposta: o prazo expira e a OS é cancelada', async () => {
    await start({ SAGA_APPROVAL_TIMEOUT_MS: '300' });
    const id = await open();
    await emit('diagnosis.completed', id);
    await emit('quote.sent', id);
    await reaches(id, 'cancelada');
    expect(
      (await received(id, 'service-order.cancelled')).payload,
    ).toMatchObject({
      reason: 'Tempo esgotado aguardando a resposta do cliente',
      refundRequired: false,
    });
  });

  it('pagamento depois do cancelamento pede estorno', async () => {
    await start();
    const id = await open();
    await api('delete', `/${id}`).expect(204);
    await received(id, 'service-order.cancelled');
    await emit('payment.confirmed', id);
    await eventually(() =>
      typesFor(id).filter((t) => t === 'service-order.cancelled').length === 2
        ? true
        : undefined,
    );
    expect(seen.filter((e) => e.sagaId === id).at(-1)?.payload).toEqual({
      orderId: id,
      reason: 'Pagamento recebido após o cancelamento da OS',
      refundRequired: true,
    });
  });

  it('evento duplicado é processado uma vez e evento fora de ordem é ignorado', async () => {
    await start();
    const id = await open();
    await emit('execution.completed', id);
    const completed = await emit('diagnosis.completed', id);
    await emit('diagnosis.completed', id, {}, completed);
    await reaches(id, 'aguardando_aprovacao');
    await wait(400);
    expect(
      typesFor(id).filter((t) => t === 'service-order.quote-requested'),
    ).toHaveLength(1);
    expect(await prisma.processedMessage.count()).toBe(2);
  });

  it('payload fora do contrato vai direto para a DLQ', async () => {
    await start();
    const id = await open();
    await emit('quote.sent', id, { quoteId: '' });
    const dead = await eventually(async () => {
      const got = await channel.get(`${queue}.dlq`, { noAck: true });
      return got === false ? undefined : got;
    });
    expect(dead.properties.headers).toMatchObject({ 'x-attempt': 1 });
    expect(String(dead.properties.headers?.['x-failure-reason'])).toContain(
      '/quoteId',
    );
  });

  it('cancelamento manual concorrente com evento compensa uma vez só', async () => {
    await start();
    const ids = await Promise.all([open(), open(), open()]);
    for (const id of ids) {
      await emit('diagnosis.completed', id);
      await reaches(id, 'aguardando_aprovacao');
    }
    const responses = await Promise.all(
      ids.map(async (id) => {
        const [res] = await Promise.all([
          api('delete', `/${id}`),
          emit('quote.failed', id, { reason: 'erro' }),
        ]);
        return res.status;
      }),
    );
    expect(responses.every((s) => [204, 409].includes(s))).toBe(true);
    for (const id of ids) {
      await received(id, 'service-order.cancelled');
      await wait(300);
      expect(
        typesFor(id).filter((t) => t === 'service-order.cancelled'),
      ).toHaveLength(1);
      expect(
        typesFor(id).filter((t) => t === 'stock.release-requested'),
      ).toHaveLength(1);
    }
  });

  it('com a saga desligada nada é publicado e o status é manual', async () => {
    await start({ SAGA_ENABLED: 'false' });
    const id = await open();
    await api('patch', `/${id}/status`, { status: 'em_diagnostico' }).expect(
      200,
    );
    await emit('diagnosis.completed', id);
    await wait(400);
    expect(await statusOf(id)).toBe('em_diagnostico');
    expect(await prisma.outboxMessage.count()).toBe(0);
    expect(await prisma.serviceOrderSaga.count()).toBe(0);
    expect(typesFor(id)).toEqual([]);
  });
});
