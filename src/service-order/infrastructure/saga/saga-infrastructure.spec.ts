import { Logger } from '@nestjs/common';
import { InMemoryOutboxStore } from '../../../messaging/outbox/outbox.store';
import { MessagingConfig } from '../../../messaging/messaging.config';
import { PermanentMessageError } from '../../../messaging/permanent-message.error';
import { createEnvelope } from '../../../messaging/message-envelope';
import { runInSagaContext } from '../../../saga-context/saga-context';
import type { ExpireSagaStepsUseCase } from '../../application/saga/expire-saga-steps.use-case';
import type { HandleSagaEventUseCase } from '../../application/saga/handle-saga-event.use-case';
import { INBOUND_EVENTS } from '../../application/saga/saga-events';
import { ContractValidator } from './contract-validator';
import { OutboxSagaEventPublisher } from './outbox-saga-event.publisher';
import { createSagaMessageHandlers } from './saga-message-handlers';
import { SagaTimeoutScheduler } from './saga-timeout.scheduler';
import { SagaConfig } from './saga.config';

const ORDER = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const contracts = new ContractValidator();

describe('SagaConfig', () => {
  it('vem desligada, com prazos padrão', () => {
    expect(new SagaConfig({})).toEqual({
      enabled: false,
      timeouts: {
        quoteMs: 3_600_000,
        approvalMs: 604_800_000,
        paymentMs: 86_400_000,
      },
      checkIntervalMs: 30_000,
    });
  });

  it('lê os valores do ambiente', () => {
    expect(
      new SagaConfig({
        SAGA_ENABLED: 'true',
        SAGA_QUOTE_TIMEOUT_MS: '1000',
        SAGA_APPROVAL_TIMEOUT_MS: '2000',
        SAGA_PAYMENT_TIMEOUT_MS: '3000',
        SAGA_TIMEOUT_CHECK_INTERVAL_MS: '500',
      }),
    ).toEqual({
      enabled: true,
      timeouts: { quoteMs: 1000, approvalMs: 2000, paymentMs: 3000 },
      checkIntervalMs: 500,
    });
  });

  it.each([
    ['SAGA_ENABLED', 'sim'],
    ['SAGA_QUOTE_TIMEOUT_MS', '99'],
    ['SAGA_APPROVAL_TIMEOUT_MS', 'x'],
    ['SAGA_PAYMENT_TIMEOUT_MS', '7776000001'],
    ['SAGA_TIMEOUT_CHECK_INTERVAL_MS', '1.5'],
  ])('recusa %s=%s', (name, value) => {
    expect(() => new SagaConfig({ [name]: value })).toThrow(name);
  });
});

describe('OutboxSagaEventPublisher', () => {
  const outbox = new InMemoryOutboxStore();
  const publisher = new OutboxSagaEventPublisher(
    outbox,
    new MessagingConfig({ MESSAGING_EXCHANGE: 'workshop.events' }),
    contracts,
  );
  const published = async () => {
    const records: unknown[] = [];
    await outbox.publishPending(10, (record) => {
      records.push(record);
      return Promise.resolve();
    });
    return records;
  };
  const payload = { orderId: ORDER, reason: 'x', refundRequired: false };

  it('grava no outbox com sagaId da OS e correlationId do contexto', async () => {
    await runInSagaContext({ sagaId: 'other', correlationId: 'corr' }, () =>
      publisher.publish('service-order.cancelled', payload),
    );
    expect(await published()).toEqual([
      {
        destination: 'workshop.events',
        envelope: expect.objectContaining({
          type: 'service-order.cancelled',
          version: 1,
          sagaId: ORDER,
          correlationId: 'corr',
          payload,
        }) as unknown,
      },
    ]);
  });

  it('gera correlationId fora de um contexto', async () => {
    await publisher.publish('service-order.cancelled', payload);
    const [record] = (await published()) as {
      envelope: { correlationId: string };
    }[];
    expect(record.envelope.correlationId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('não grava evento que viola o contrato', async () => {
    await expect(
      publisher.publish('service-order.cancelled', {
        ...payload,
        reason: '',
      }),
    ).rejects.toThrow('payload de service-order.cancelled v1 inválido');
    expect(await published()).toEqual([]);
  });
});

describe('handlers de mensagens da saga', () => {
  const execute = jest.fn().mockResolvedValue(undefined);
  const handlers = createSagaMessageHandlers(
    { execute } as unknown as HandleSagaEventUseCase,
    contracts,
  );
  const handler = (type: string) => handlers.find((h) => h.type === type)!;
  const envelope = (type: string, payload: unknown, version = 1) =>
    createEnvelope(type, payload, {
      sagaId: ORDER,
      correlationId: 'c',
      version,
    });

  beforeEach(() => execute.mockClear());

  it('registra um handler por evento consumido', () => {
    expect(handlers.map(({ type }) => type)).toEqual(
      Object.values(INBOUND_EVENTS),
    );
  });

  it('valida e repassa o evento', async () => {
    await handler('diagnosis.failed').handle(
      envelope('diagnosis.failed', { orderId: ORDER, reason: 'motor' }),
    );
    expect(execute).toHaveBeenCalledWith({
      type: 'diagnosis.failed',
      orderId: ORDER,
      reason: 'motor',
    });
  });

  it.each([
    ['payload inválido', { orderId: 'x' }, 1],
    ['versão desconhecida', { orderId: ORDER }, 2],
  ])('%s vira erro permanente', async (_, payload, version) => {
    await expect(
      handler('diagnosis.started').handle(
        envelope('diagnosis.started', payload, version),
      ),
    ).rejects.toBeInstanceOf(PermanentMessageError);
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('SagaTimeoutScheduler', () => {
  const enabled = new SagaConfig({
    SAGA_ENABLED: 'true',
    SAGA_TIMEOUT_CHECK_INTERVAL_MS: '1000',
  });
  let execute: jest.Mock;
  let expire: ExpireSagaStepsUseCase;

  beforeEach(() => {
    execute = jest.fn().mockResolvedValue(0);
    expire = { execute } as unknown as ExpireSagaStepsUseCase;
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  it('verifica os prazos periodicamente e para no destroy', async () => {
    jest.useFakeTimers();
    try {
      const scheduler = new SagaTimeoutScheduler(enabled, expire);
      scheduler.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(2000);
      expect(execute).toHaveBeenCalledTimes(2);
      await scheduler.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(5000);
      expect(execute).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ['desligada', new SagaConfig({}), true],
    ['sem caso de uso', enabled, false],
  ])('não agenda com a saga %s', async (_, config, withUseCase) => {
    jest.useFakeTimers();
    try {
      const scheduler = new SagaTimeoutScheduler(
        config,
        withUseCase ? expire : null,
      );
      scheduler.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(5000);
      await scheduler.tick();
      expect(execute).toHaveBeenCalledTimes(withUseCase ? 1 : 0);
      await scheduler.onModuleDestroy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('não sobrepõe verificações, registra expiradas e falhas', async () => {
    let finish: (value: number) => void = () => undefined;
    execute.mockImplementationOnce(
      () => new Promise<number>((resolve) => (finish = resolve)),
    );
    const scheduler = new SagaTimeoutScheduler(enabled, expire);
    const first = scheduler.tick();
    const second = scheduler.tick();
    finish(2);
    await Promise.all([first, second]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(Logger.prototype.warn).toHaveBeenCalledWith('2 saga(s) expirada(s)');
    execute.mockRejectedValueOnce(new Error('banco fora'));
    await scheduler.tick();
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      'Falha ao verificar prazos: banco fora',
    );
  });
});
