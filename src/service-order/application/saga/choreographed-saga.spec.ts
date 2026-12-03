import {
  buildItem,
  buildOrder,
  FakeServiceOrderRepository,
  ImmediateUnitOfWork,
} from '../../../../test/support/service-order-fakes';
import { Money } from '../../domain/money';
import type { ServiceOrderStatus } from '../../domain/service-order-status';
import { CancelServiceOrderUseCase } from '../use-cases/cancel-service-order.use-case';
import { OpenServiceOrderUseCase } from '../use-cases/open-service-order.use-case';
import { RemoveServiceOrderUseCase } from '../use-cases/remove-service-order.use-case';
import { AdvanceServiceOrderStatusUseCase } from '../use-cases/advance-service-order-status.use-case';
import { ApproveQuoteUseCase } from '../use-cases/approve-quote.use-case';
import { FakeRegistryGateway } from '../../../../test/support/service-order-fakes';
import { ChoreographedSaga } from './choreographed-saga';
import { ExpireSagaStepsUseCase } from './expire-saga-steps.use-case';
import { HandleSagaEventUseCase } from './handle-saga-event.use-case';
import { SagaEventPublisher } from './saga-event.publisher';
import { SagaMetrics } from './saga-metrics';
import {
  INBOUND_EVENTS,
  type InboundEventType,
  type OutboundPayloads,
} from './saga-events';
import type { SagaState, SagaStep } from './saga-state';
import { SagaStateRepository } from './saga-state.repository';
import {
  SagaControlledTransitionException,
  SagaEventTooEarlyError,
} from './saga.exceptions';

const ORDER = 'order-1';
const timeouts = { quoteMs: 1000, approvalMs: 2000, paymentMs: 3000 };

class FakeSagaStates extends SagaStateRepository {
  readonly states = new Map<string, SagaState>();
  readonly locks: string[] = [];

  lock(orderId: string): Promise<SagaState | null> {
    this.locks.push(orderId);
    const state = this.states.get(orderId);
    return Promise.resolve(state ? { ...state } : null);
  }

  save(state: SagaState): Promise<void> {
    this.states.set(state.orderId, { ...state });
    return Promise.resolve();
  }

  findExpired(now: Date): Promise<string[]> {
    return Promise.resolve(
      [...this.states.values()]
        .filter((s) => s.deadlineAt && s.deadlineAt <= now)
        .map((s) => s.orderId),
    );
  }
}

class RecordingSagaMetrics extends SagaMetrics {
  readonly records: string[] = [];

  eventApplied(type: string): void {
    this.records.push(`applied ${type}`);
  }

  eventIgnored(type: string): void {
    this.records.push(`ignored ${type}`);
  }

  eventDeferred(type: string): void {
    this.records.push(`deferred ${type}`);
  }

  compensated(trigger: string): void {
    this.records.push(`compensated ${trigger}`);
  }
}

class FakeEvents extends SagaEventPublisher {
  readonly published: { type: string; payload: unknown }[] = [];

  publish<T extends keyof OutboundPayloads>(
    type: T,
    payload: OutboundPayloads[T],
  ): Promise<void> {
    this.published.push({ type, payload });
    return Promise.resolve();
  }

  types(): string[] {
    return this.published.map(({ type }) => type);
  }
}

describe('ChoreographedSaga', () => {
  let orders: FakeServiceOrderRepository;
  let states: FakeSagaStates;
  let events: FakeEvents;
  let warn: jest.Mock;
  let saga: ChoreographedSaga;
  let handle: HandleSagaEventUseCase;
  let sagaMetrics: RecordingSagaMetrics;

  const seed = (
    status: ServiceOrderStatus,
    step: SagaStep,
    overrides: Partial<SagaState> = {},
    items = [
      buildItem({ type: 'PART', catalogItemId: 1, quantity: 2 }),
      buildItem({
        type: 'SERVICE',
        catalogItemId: 9,
        quantity: 1,
        unitPrice: Money.fromCents(10000),
      }),
    ],
  ) => {
    const order = buildOrder(status, { items });
    orders.stored.set(ORDER, order);
    states.states.set(ORDER, {
      orderId: ORDER,
      step,
      deadlineAt: null,
      stockReserved: false,
      ...overrides,
    });
  };
  const send = (type: InboundEventType, reason?: string) =>
    handle.execute({ type, orderId: ORDER, reason });
  const order = () => orders.stored.get(ORDER)!;
  const state = () => states.states.get(ORDER)!;
  const lastHistory = () => orders.history.get(ORDER)?.at(-1);

  beforeEach(() => {
    orders = new FakeServiceOrderRepository();
    states = new FakeSagaStates();
    events = new FakeEvents();
    warn = jest.fn();
    sagaMetrics = new RecordingSagaMetrics();
    saga = new ChoreographedSaga(
      orders,
      states,
      events,
      timeouts,
      { warn },
      sagaMetrics,
    );
    handle = new HandleSagaEventUseCase(saga, new ImmediateUnitOfWork());
    jest.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') });
  });

  afterEach(() => jest.useRealTimers());

  describe('início', () => {
    it('abrir a OS cria a saga e publica service-order.opened', async () => {
      const open = new OpenServiceOrderUseCase(
        orders,
        new FakeRegistryGateway(),
        saga,
        new ImmediateUnitOfWork(),
      );
      const { id } = await open.execute({
        mechanicId: 7,
        customerId: 'customer-1',
        vehicleId: 'vehicle-1',
      });
      expect(states.states.get(id)).toEqual({
        orderId: id,
        step: 'AWAITING_DIAGNOSIS',
        deadlineAt: null,
        stockReserved: false,
      });
      expect(events.published).toEqual([
        {
          type: 'service-order.opened',
          payload: {
            orderId: id,
            mechanicId: 7,
            customerId: 'customer-1',
            vehicleId: 'vehicle-1',
          },
        },
      ]);
    });
  });

  describe('caminho feliz', () => {
    it('percorre diagnóstico, orçamento, pagamento e execução', async () => {
      seed('RECEIVED', 'AWAITING_DIAGNOSIS');

      await send(INBOUND_EVENTS.DIAGNOSIS_STARTED);
      expect([order().status, state().step]).toEqual([
        'IN_DIAGNOSIS',
        'IN_DIAGNOSIS',
      ]);

      await send(INBOUND_EVENTS.DIAGNOSIS_COMPLETED);
      expect([order().status, state().step]).toEqual([
        'AWAITING_APPROVAL',
        'AWAITING_QUOTE',
      ]);
      expect(state()).toMatchObject({
        stockReserved: true,
        deadlineAt: new Date('2026-01-01T00:00:01Z'),
      });
      expect(events.published).toEqual([
        {
          type: 'service-order.quote-requested',
          payload: {
            orderId: ORDER,
            customer: order().customer,
            vehicle: order().vehicle,
            items: [
              {
                type: 'PART',
                catalogItemId: 1,
                name: 'Filtro',
                quantity: 2,
                unitPrice: '19.90',
                total: '39.80',
              },
              {
                type: 'SERVICE',
                catalogItemId: 9,
                name: 'Filtro',
                quantity: 1,
                unitPrice: '100.00',
                total: '100.00',
              },
            ],
            total: '139.80',
            currency: 'BRL',
          },
        },
        {
          type: 'stock.reservation-requested',
          payload: {
            orderId: ORDER,
            items: [{ type: 'PART', catalogItemId: 1, quantity: 2 }],
          },
        },
      ]);

      await send(INBOUND_EVENTS.QUOTE_SENT);
      expect(state()).toMatchObject({
        step: 'AWAITING_CUSTOMER',
        deadlineAt: new Date('2026-01-01T00:00:02Z'),
      });
      await send(INBOUND_EVENTS.QUOTE_APPROVED);
      expect(state()).toMatchObject({
        step: 'AWAITING_PAYMENT',
        deadlineAt: new Date('2026-01-01T00:00:03Z'),
      });
      expect(order().status).toBe('AWAITING_APPROVAL');

      await send(INBOUND_EVENTS.PAYMENT_CONFIRMED);
      expect([order().status, state().step, state().deadlineAt]).toEqual([
        'IN_EXECUTION',
        'IN_EXECUTION',
        null,
      ]);
      expect(lastHistory()).toMatchObject({
        userId: null,
        reason: 'Pagamento confirmado',
      });

      await send(INBOUND_EVENTS.EXECUTION_COMPLETED);
      expect([order().status, state().step]).toEqual(['FINISHED', 'COMPLETED']);
      expect(events.types()).toHaveLength(2);
      expect(sagaMetrics.records).toEqual([
        'applied diagnosis.started',
        'applied diagnosis.completed',
        'applied quote.sent',
        'applied quote.approved',
        'applied payment.confirmed',
        'applied execution.completed',
      ]);
    });

    it('diagnóstico concluído sem início explícito passa por em diagnóstico', async () => {
      seed('RECEIVED', 'AWAITING_DIAGNOSIS');
      await send(INBOUND_EVENTS.DIAGNOSIS_COMPLETED);
      expect(
        orders.history.get(ORDER)?.map(({ newStatus }) => newStatus),
      ).toEqual(['IN_DIAGNOSIS', 'AWAITING_APPROVAL']);
    });

    it('só serviços não reservam estoque', async () => {
      seed('IN_DIAGNOSIS', 'IN_DIAGNOSIS', {}, [
        buildItem({ type: 'SERVICE' }),
      ]);
      await send(INBOUND_EVENTS.DIAGNOSIS_COMPLETED);
      expect(events.types()).toEqual(['service-order.quote-requested']);
      expect(state().stockReserved).toBe(false);
    });

    it('aceita pagamento confirmado sem aprovação explícita', async () => {
      seed('AWAITING_APPROVAL', 'AWAITING_CUSTOMER');
      await send(INBOUND_EVENTS.PAYMENT_CONFIRMED);
      expect(order().status).toBe('IN_EXECUTION');
    });

    it('diagnóstico iniciado com a OS já em diagnóstico só muda o passo', async () => {
      seed('IN_DIAGNOSIS', 'AWAITING_DIAGNOSIS');
      await send(INBOUND_EVENTS.DIAGNOSIS_STARTED);
      expect(state().step).toBe('IN_DIAGNOSIS');
      expect(orders.history.get(ORDER)).toBeUndefined();
    });
  });

  describe('compensações', () => {
    it.each([
      [
        INBOUND_EVENTS.DIAGNOSIS_FAILED,
        'IN_DIAGNOSIS',
        'IN_DIAGNOSIS',
        false,
        'Falha no diagnóstico: motor',
      ],
      [
        INBOUND_EVENTS.QUOTE_FAILED,
        'AWAITING_APPROVAL',
        'AWAITING_QUOTE',
        true,
        'Falha no orçamento: motor',
      ],
      [
        INBOUND_EVENTS.PAYMENT_FAILED,
        'AWAITING_APPROVAL',
        'AWAITING_PAYMENT',
        true,
        'Falha no pagamento: motor',
      ],
    ] as const)(
      '%s cancela, avisa sem estorno e libera o estoque reservado',
      async (type, status, step, reserved, reason) => {
        seed(status, step, { stockReserved: reserved });
        await send(type, 'motor');
        expect(order().status).toBe('CANCELLED');
        expect(lastHistory()).toMatchObject({ reason, userId: null });
        expect(state()).toEqual({
          orderId: ORDER,
          step: 'COMPENSATED',
          deadlineAt: null,
          stockReserved: false,
        });
        expect(events.published[0]).toEqual({
          type: 'service-order.cancelled',
          payload: { orderId: ORDER, reason, refundRequired: false },
        });
        expect(events.types()).toEqual(
          reserved
            ? ['service-order.cancelled', 'stock.release-requested']
            : ['service-order.cancelled'],
        );
        expect(sagaMetrics.records).toEqual([
          `compensated ${type}`,
          `applied ${type}`,
        ]);
      },
    );

    it('falha na execução cancela pedindo estorno', async () => {
      seed('IN_EXECUTION', 'IN_EXECUTION', { stockReserved: true });
      await send(INBOUND_EVENTS.EXECUTION_FAILED, 'peça errada');
      expect(order().status).toBe('CANCELLED');
      expect(events.published).toEqual([
        {
          type: 'service-order.cancelled',
          payload: {
            orderId: ORDER,
            reason: 'Falha na execução: peça errada',
            refundRequired: true,
          },
        },
        {
          type: 'stock.release-requested',
          payload: {
            orderId: ORDER,
            items: [{ type: 'PART', catalogItemId: 1, quantity: 2 }],
          },
        },
      ]);
    });

    it('orçamento rejeitado marca rejeitada e libera o estoque sem cancelar', async () => {
      seed('AWAITING_APPROVAL', 'AWAITING_CUSTOMER', { stockReserved: true });
      await send(INBOUND_EVENTS.QUOTE_REJECTED, 'caro');
      expect(order().status).toBe('REJECTED');
      expect(lastHistory()).toMatchObject({
        reason: 'Orçamento rejeitado: caro',
      });
      expect(events.types()).toEqual(['stock.release-requested']);
      expect(state().step).toBe('COMPENSATED');
      expect(sagaMetrics.records).toContain('compensated quote.rejected');
    });

    it('diagnóstico concluído sem itens cancela', async () => {
      seed('IN_DIAGNOSIS', 'IN_DIAGNOSIS', {}, []);
      await send(INBOUND_EVENTS.DIAGNOSIS_COMPLETED);
      expect(order().status).toBe('CANCELLED');
      expect(lastHistory()).toMatchObject({
        reason: 'Diagnóstico concluído sem itens na OS',
      });
      expect(events.types()).toEqual(['service-order.cancelled']);
    });

    it('usa motivo padrão quando o evento não informa', async () => {
      seed('IN_DIAGNOSIS', 'IN_DIAGNOSIS');
      await send(INBOUND_EVENTS.DIAGNOSIS_FAILED);
      expect(lastHistory()).toMatchObject({
        reason: 'Falha no diagnóstico: sem motivo informado',
      });
    });

    it('pagamento depois do cancelamento pede estorno', async () => {
      seed('CANCELLED', 'COMPENSATED');
      await send(INBOUND_EVENTS.PAYMENT_CONFIRMED);
      expect(events.published).toEqual([
        {
          type: 'service-order.cancelled',
          payload: {
            orderId: ORDER,
            reason: 'Pagamento recebido após o cancelamento da OS',
            refundRequired: true,
          },
        },
      ]);
      expect(order().status).toBe('CANCELLED');
      expect(warn).toHaveBeenCalled();
      expect(sagaMetrics.records).toEqual(['applied payment.confirmed']);
    });
  });

  describe('eventos fora de ordem', () => {
    it.each([
      [INBOUND_EVENTS.QUOTE_APPROVED, 'AWAITING_DIAGNOSIS'],
      [INBOUND_EVENTS.EXECUTION_COMPLETED, 'AWAITING_PAYMENT'],
      [INBOUND_EVENTS.EXECUTION_FAILED, 'AWAITING_PAYMENT'],
      [INBOUND_EVENTS.PAYMENT_CONFIRMED, 'AWAITING_QUOTE'],
      [INBOUND_EVENTS.QUOTE_SENT, 'IN_DIAGNOSIS'],
    ] as const)('adia %s que chega no passo %s', async (type, step) => {
      seed('RECEIVED', step);
      const before = { ...state() };
      await expect(send(type)).rejects.toThrow(
        new SagaEventTooEarlyError(type, ORDER, step),
      );
      expect(state()).toEqual(before);
      expect(events.published).toEqual([]);
      expect(sagaMetrics.records).toEqual([`deferred ${type}`]);
    });

    it.each([
      [INBOUND_EVENTS.DIAGNOSIS_COMPLETED, 'AWAITING_QUOTE'],
      [INBOUND_EVENTS.DIAGNOSIS_STARTED, 'IN_DIAGNOSIS'],
      [INBOUND_EVENTS.QUOTE_SENT, 'COMPLETED'],
      [INBOUND_EVENTS.EXECUTION_FAILED, 'COMPENSATED'],
      [INBOUND_EVENTS.EXECUTION_COMPLETED, 'COMPENSATED'],
      [INBOUND_EVENTS.PAYMENT_FAILED, 'IN_EXECUTION'],
      [INBOUND_EVENTS.QUOTE_APPROVED, 'AWAITING_PAYMENT'],
    ] as const)('ignora %s atrasado no passo %s', async (type, step) => {
      seed('RECEIVED', step);
      const before = { ...state() };
      await send(type);
      expect(state()).toEqual(before);
      expect(order().status).toBe('RECEIVED');
      expect(events.published).toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        `Evento ${type} ignorado para a OS ${ORDER}: passo atual ${step}`,
      );
      expect(sagaMetrics.records).toEqual([`ignored ${type}`]);
    });

    it('ignora OS sem saga', async () => {
      await send(INBOUND_EVENTS.DIAGNOSIS_STARTED);
      expect(warn).toHaveBeenCalledWith(
        `Evento diagnosis.started ignorado para a OS ${ORDER}: saga inexistente`,
      );
    });

    it('ignora OS removida', async () => {
      seed('RECEIVED', 'AWAITING_DIAGNOSIS');
      orders.stored.set(
        ORDER,
        buildOrder('CANCELLED', { deletedAt: new Date() }),
      );
      await send(INBOUND_EVENTS.DIAGNOSIS_STARTED);
      expect(warn).toHaveBeenCalledWith(
        `Evento diagnosis.started ignorado para a OS ${ORDER}: OS removida`,
      );
    });

    it('trava a saga antes de reagir', async () => {
      seed('RECEIVED', 'AWAITING_DIAGNOSIS');
      await send(INBOUND_EVENTS.DIAGNOSIS_STARTED);
      expect(states.locks).toEqual([ORDER]);
    });
  });

  describe('prazos', () => {
    const expire = () =>
      new ExpireSagaStepsUseCase(saga, states, new ImmediateUnitOfWork(), {
        warn,
      }).execute(new Date());

    it.each([
      ['AWAITING_QUOTE', 'o orçamento do Billing'],
      ['AWAITING_CUSTOMER', 'a resposta do cliente'],
      ['AWAITING_PAYMENT', 'o pagamento'],
    ] as const)('cancela quando %s expira', async (step, label) => {
      seed('AWAITING_APPROVAL', step, {
        deadlineAt: new Date('2025-12-31T23:59:59Z'),
        stockReserved: true,
      });
      expect(await expire()).toBe(1);
      expect(order().status).toBe('CANCELLED');
      expect(events.published[0]).toEqual({
        type: 'service-order.cancelled',
        payload: {
          orderId: ORDER,
          reason: `Tempo esgotado aguardando ${label}`,
          refundRequired: false,
        },
      });
      expect(events.types()).toContain('stock.release-requested');
      expect(sagaMetrics.records).toEqual(['compensated timeout']);
    });

    it('não cancela antes do prazo nem saga encerrada', async () => {
      seed('AWAITING_APPROVAL', 'AWAITING_QUOTE', {
        deadlineAt: new Date('2026-01-01T00:00:01Z'),
      });
      await saga.expire(ORDER, new Date());
      states.states.set(ORDER, {
        ...state(),
        step: 'COMPENSATED',
        deadlineAt: new Date('2025-01-01T00:00:00Z'),
      });
      await saga.expire(ORDER, new Date());
      await saga.expire('other', new Date());
      expect(order().status).toBe('AWAITING_APPROVAL');
      expect(events.published).toEqual([]);
    });

    it('ignora OS removida ao expirar', async () => {
      seed('AWAITING_APPROVAL', 'AWAITING_QUOTE', {
        deadlineAt: new Date('2025-01-01T00:00:00Z'),
      });
      orders.stored.set(
        ORDER,
        buildOrder('CANCELLED', { deletedAt: new Date() }),
      );
      await saga.expire(ORDER, new Date());
      expect(events.published).toEqual([]);
    });

    it('continua quando uma saga falha ao expirar', async () => {
      seed('AWAITING_APPROVAL', 'AWAITING_QUOTE', {
        deadlineAt: new Date('2025-01-01T00:00:00Z'),
      });
      states.states.set('order-2', {
        orderId: 'order-2',
        step: 'AWAITING_QUOTE',
        deadlineAt: new Date('2025-01-01T00:00:00Z'),
        stockReserved: false,
      });
      jest
        .spyOn(states, 'lock')
        .mockRejectedValueOnce(new Error('lock'))
        .mockImplementation((id) =>
          Promise.resolve(states.states.get(id) ?? null),
        );
      expect(await expire()).toBe(1);
      expect(warn).toHaveBeenCalledWith(
        `Falha ao expirar a saga da OS ${ORDER}: lock`,
      );
      jest.spyOn(states, 'lock').mockRejectedValueOnce('texto');
      states.states.set(ORDER, { ...state(), step: 'AWAITING_QUOTE' });
      await expire();
      expect(warn).toHaveBeenCalledWith(
        `Falha ao expirar a saga da OS ${ORDER}: texto`,
      );
    });
  });

  describe('integração com os casos de uso', () => {
    const unitOfWork = new ImmediateUnitOfWork();
    const staff = { kind: 'USER', userId: 5, isAdmin: false } as const;
    const admin = { kind: 'USER', userId: 1, isAdmin: true } as const;

    it('cancelamento manual avisa e libera o estoque', async () => {
      seed('AWAITING_APPROVAL', 'AWAITING_CUSTOMER', { stockReserved: true });
      await new CancelServiceOrderUseCase(orders, saga, unitOfWork).execute({
        orderId: ORDER,
        actor: staff,
      });
      expect(events.published).toEqual([
        {
          type: 'service-order.cancelled',
          payload: {
            orderId: ORDER,
            reason: 'Cancelada pelo usuário 5',
            refundRequired: false,
          },
        },
        expect.objectContaining({ type: 'stock.release-requested' }),
      ]);
      expect(state().step).toBe('COMPENSATED');
      expect(sagaMetrics.records).toEqual(['compensated manual']);
    });

    it('remover OS em execução pede estorno', async () => {
      seed('IN_EXECUTION', 'IN_EXECUTION');
      await new RemoveServiceOrderUseCase(orders, saga, unitOfWork).execute({
        orderId: ORDER,
        actor: admin,
        reason: 'cliente desistiu',
      });
      expect(events.published).toEqual([
        {
          type: 'service-order.cancelled',
          payload: {
            orderId: ORDER,
            reason: 'cliente desistiu',
            refundRequired: true,
          },
        },
      ]);
    });

    it('remover OS finalizada não publica nada', async () => {
      seed('FINISHED', 'COMPLETED');
      await new RemoveServiceOrderUseCase(orders, saga, unitOfWork).execute({
        orderId: ORDER,
        actor: staff,
      });
      expect(events.published).toEqual([]);
    });

    it('cancelar OS sem saga ou com saga encerrada não publica nada', async () => {
      seed('RECEIVED', 'COMPENSATED');
      await new CancelServiceOrderUseCase(orders, saga, unitOfWork).execute({
        orderId: ORDER,
        actor: { kind: 'SYSTEM' },
      });
      states.states.clear();
      orders.stored.set(ORDER, buildOrder('RECEIVED'));
      await new CancelServiceOrderUseCase(orders, saga, unitOfWork).execute({
        orderId: ORDER,
        actor: { kind: 'SYSTEM' },
      });
      expect(events.published).toEqual([]);
    });

    it.each([
      ['RECEIVED', 'IN_DIAGNOSIS'],
      ['IN_DIAGNOSIS', 'AWAITING_APPROVAL'],
      ['IN_EXECUTION', 'FINISHED'],
      ['FINISHED', 'CANCELLED'],
    ] as const)('bloqueia mudança manual de %s para %s', async (from, to) => {
      seed(from, 'IN_DIAGNOSIS');
      await expect(
        new AdvanceServiceOrderStatusUseCase(orders, saga, unitOfWork).execute({
          orderId: ORDER,
          status: to,
        }),
      ).rejects.toBeInstanceOf(SagaControlledTransitionException);
      expect(order().status).toBe(from);
    });

    it('permite entregar manualmente a OS finalizada', async () => {
      seed('FINISHED', 'COMPLETED');
      await new AdvanceServiceOrderStatusUseCase(
        orders,
        saga,
        unitOfWork,
      ).execute({
        orderId: ORDER,
        status: 'DELIVERED',
      });
      expect(order().status).toBe('DELIVERED');
    });

    it('bloqueia aprovação manual do orçamento', async () => {
      seed('AWAITING_APPROVAL', 'AWAITING_CUSTOMER');
      await expect(
        new ApproveQuoteUseCase(orders, saga, unitOfWork).execute({
          orderId: ORDER,
        }),
      ).rejects.toBeInstanceOf(SagaControlledTransitionException);
    });
  });
});
