import type { ServiceOrder } from '../../domain/service-order.entity';
import type { ServiceOrderRepository } from '../../domain/service-order.repository';
import type { ServiceOrderStatus } from '../../domain/service-order-status';
import { SagaCoordinator } from './saga-coordinator';
import type { SagaMetrics } from './saga-metrics';
import type { SagaEventPublisher } from './saga-event.publisher';
import {
  INBOUND_EVENTS,
  type InboundEventType,
  type InboundSagaEvent,
  OUTBOUND_EVENTS,
  type StockItem,
} from './saga-events';
import {
  isBefore,
  isTerminal,
  type SagaState,
  type SagaStep,
  type SagaTimeouts,
} from './saga-state';
import type { SagaStateRepository } from './saga-state.repository';
import {
  SagaControlledTransitionException,
  SagaEventTooEarlyError,
} from './saga.exceptions';

export type SagaLogger = { warn(message: string): void };

type Reaction = {
  from: readonly SagaStep[];
  apply: (
    order: ServiceOrder,
    state: SagaState,
    reason: string,
    trigger: string,
  ) => Promise<void>;
};

const BEFORE_QUOTE: readonly SagaStep[] = [
  'AWAITING_DIAGNOSIS',
  'IN_DIAGNOSIS',
];
const QUOTING: readonly SagaStep[] = ['AWAITING_QUOTE', 'AWAITING_CUSTOMER'];

const STEP_LABEL: Partial<Record<SagaStep, string>> = {
  AWAITING_QUOTE: 'o orçamento do Billing',
  AWAITING_CUSTOMER: 'a resposta do cliente',
  AWAITING_PAYMENT: 'o pagamento',
};

export class ChoreographedSaga extends SagaCoordinator {
  readonly enabled = true;
  private readonly reactions: Record<InboundEventType, Reaction>;

  constructor(
    private readonly orders: ServiceOrderRepository,
    private readonly states: SagaStateRepository,
    private readonly events: SagaEventPublisher,
    private readonly timeouts: SagaTimeouts,
    private readonly logger: SagaLogger,
    private readonly metrics: SagaMetrics,
  ) {
    super();
    this.reactions = {
      [INBOUND_EVENTS.DIAGNOSIS_STARTED]: {
        from: ['AWAITING_DIAGNOSIS'],
        apply: (order, state) => this.startDiagnosis(order, state),
      },
      [INBOUND_EVENTS.DIAGNOSIS_COMPLETED]: {
        from: BEFORE_QUOTE,
        apply: (order, state) => this.requestQuote(order, state),
      },
      [INBOUND_EVENTS.DIAGNOSIS_FAILED]: {
        from: BEFORE_QUOTE,
        apply: (order, state, reason, trigger) =>
          this.compensate(
            order,
            state,
            `Falha no diagnóstico: ${reason}`,
            trigger,
          ),
      },
      [INBOUND_EVENTS.QUOTE_SENT]: {
        from: ['AWAITING_QUOTE'],
        apply: (_, state) => this.moveTo(state, 'AWAITING_CUSTOMER'),
      },
      [INBOUND_EVENTS.QUOTE_APPROVED]: {
        from: QUOTING,
        apply: (_, state) => this.moveTo(state, 'AWAITING_PAYMENT'),
      },
      [INBOUND_EVENTS.QUOTE_REJECTED]: {
        from: QUOTING,
        apply: (order, state, reason) => this.reject(order, state, reason),
      },
      [INBOUND_EVENTS.QUOTE_FAILED]: {
        from: QUOTING,
        apply: (order, state, reason, trigger) =>
          this.compensate(
            order,
            state,
            `Falha no orçamento: ${reason}`,
            trigger,
          ),
      },
      [INBOUND_EVENTS.PAYMENT_CONFIRMED]: {
        from: ['AWAITING_CUSTOMER', 'AWAITING_PAYMENT'],
        apply: (order, state) => this.startExecution(order, state),
      },
      [INBOUND_EVENTS.PAYMENT_FAILED]: {
        from: ['AWAITING_PAYMENT'],
        apply: (order, state, reason, trigger) =>
          this.compensate(
            order,
            state,
            `Falha no pagamento: ${reason}`,
            trigger,
          ),
      },
      [INBOUND_EVENTS.EXECUTION_COMPLETED]: {
        from: ['IN_EXECUTION'],
        apply: (order, state) => this.finish(order, state),
      },
      [INBOUND_EVENTS.EXECUTION_FAILED]: {
        from: ['IN_EXECUTION'],
        apply: (order, state, reason, trigger) =>
          this.compensate(
            order,
            state,
            `Falha na execução: ${reason}`,
            trigger,
            true,
          ),
      },
    };
  }

  async opened(order: ServiceOrder): Promise<void> {
    await this.states.save({
      orderId: order.id,
      step: 'AWAITING_DIAGNOSIS',
      deadlineAt: null,
      stockReserved: false,
    });
    await this.events.publish(OUTBOUND_EVENTS.OPENED, {
      orderId: order.id,
      mechanicId: order.mechanic.id,
      customerId: order.customer.id,
      vehicleId: order.vehicle.id,
    });
  }

  async cancelled(order: ServiceOrder, reason: string): Promise<void> {
    const state = await this.states.lock(order.id);
    if (!state || isTerminal(state.step)) return;
    await this.close(
      order,
      state,
      reason,
      'manual',
      state.step === 'IN_EXECUTION',
    );
  }

  assertManualStatusChange(
    current: ServiceOrderStatus,
    target: ServiceOrderStatus,
  ): void {
    if (current !== 'FINISHED' || target !== 'DELIVERED') {
      throw new SagaControlledTransitionException();
    }
  }

  assertManualApproval(): void {
    throw new SagaControlledTransitionException();
  }

  async handle({ type, orderId, reason }: InboundSagaEvent): Promise<void> {
    const state = await this.states.lock(orderId);
    if (!state) return this.ignore(type, orderId, 'saga inexistente');
    if (
      type === INBOUND_EVENTS.PAYMENT_CONFIRMED &&
      state.step === 'COMPENSATED'
    ) {
      this.metrics.eventApplied(type);
      return this.refundLatePayment(orderId);
    }
    const reaction = this.reactions[type];
    if (!reaction.from.includes(state.step)) {
      if (isBefore(state.step, reaction.from)) {
        this.metrics.eventDeferred(type);
        throw new SagaEventTooEarlyError(type, orderId, state.step);
      }
      return this.ignore(type, orderId, `passo atual ${state.step}`);
    }
    const order = await this.orders.findById(orderId);
    if (!order) return this.ignore(type, orderId, 'OS removida');
    await reaction.apply(order, state, reason ?? 'sem motivo informado', type);
    this.metrics.eventApplied(type);
  }

  async expire(orderId: string, now: Date): Promise<void> {
    const state = await this.states.lock(orderId);
    if (
      !state?.deadlineAt ||
      isTerminal(state.step) ||
      state.deadlineAt > now
    ) {
      return;
    }
    const order = await this.orders.findById(orderId);
    if (!order) return;
    await this.compensate(
      order,
      state,
      `Tempo esgotado aguardando ${STEP_LABEL[state.step] ?? state.step}`,
      'timeout',
    );
  }

  private async startDiagnosis(
    order: ServiceOrder,
    state: SagaState,
  ): Promise<void> {
    if (order.status === 'RECEIVED') {
      order.advanceTo('IN_DIAGNOSIS', { reason: 'Diagnóstico iniciado' });
      await this.orders.save(order);
    }
    await this.moveTo(state, 'IN_DIAGNOSIS');
  }

  private async requestQuote(
    order: ServiceOrder,
    state: SagaState,
  ): Promise<void> {
    if (order.items.length === 0) {
      return this.compensate(
        order,
        state,
        'Diagnóstico concluído sem itens na OS',
        INBOUND_EVENTS.DIAGNOSIS_COMPLETED,
      );
    }
    if (order.status === 'RECEIVED') {
      order.advanceTo('IN_DIAGNOSIS', { reason: 'Diagnóstico iniciado' });
    }
    order.advanceTo('AWAITING_APPROVAL', { reason: 'Diagnóstico concluído' });
    await this.orders.save(order);
    await this.events.publish(OUTBOUND_EVENTS.QUOTE_REQUESTED, {
      orderId: order.id,
      customer: { ...order.customer },
      vehicle: { ...order.vehicle },
      items: order.items.map((item) => ({
        type: item.type,
        catalogItemId: item.catalogItemId,
        name: item.name,
        quantity: item.quantity,
        unitPrice: item.unitPrice.toString(),
        total: item.total().toString(),
      })),
      total: order.total().toString(),
      currency: 'BRL',
    });
    const stock = stockItems(order);
    if (stock.length > 0) {
      await this.events.publish(OUTBOUND_EVENTS.STOCK_RESERVATION_REQUESTED, {
        orderId: order.id,
        items: stock,
      });
    }
    await this.moveTo(
      { ...state, stockReserved: stock.length > 0 },
      'AWAITING_QUOTE',
    );
  }

  private async reject(
    order: ServiceOrder,
    state: SagaState,
    reason: string,
  ): Promise<void> {
    order.rejectQuote({ reason: `Orçamento rejeitado: ${reason}` });
    await this.orders.save(order);
    await this.releaseStock(order, state);
    await this.moveTo(state, 'COMPENSATED');
    this.metrics.compensated(INBOUND_EVENTS.QUOTE_REJECTED);
  }

  private async startExecution(
    order: ServiceOrder,
    state: SagaState,
  ): Promise<void> {
    order.approveQuote({ reason: 'Pagamento confirmado' });
    await this.orders.save(order);
    await this.moveTo(state, 'IN_EXECUTION');
  }

  private async finish(order: ServiceOrder, state: SagaState): Promise<void> {
    order.advanceTo('FINISHED', { reason: 'Execução concluída' });
    await this.orders.save(order);
    await this.moveTo(state, 'COMPLETED');
  }

  private async compensate(
    order: ServiceOrder,
    state: SagaState,
    reason: string,
    trigger: string,
    refundRequired = false,
  ): Promise<void> {
    order.cancel({ reason });
    await this.orders.save(order);
    await this.close(order, state, reason, trigger, refundRequired);
  }

  private async close(
    order: ServiceOrder,
    state: SagaState,
    reason: string,
    trigger: string,
    refundRequired: boolean,
  ): Promise<void> {
    await this.events.publish(OUTBOUND_EVENTS.CANCELLED, {
      orderId: order.id,
      reason,
      refundRequired,
    });
    await this.releaseStock(order, state);
    await this.moveTo(state, 'COMPENSATED');
    this.metrics.compensated(trigger);
  }

  private async releaseStock(
    order: ServiceOrder,
    state: SagaState,
  ): Promise<void> {
    if (!state.stockReserved) return;
    await this.events.publish(OUTBOUND_EVENTS.STOCK_RELEASE_REQUESTED, {
      orderId: order.id,
      items: stockItems(order),
    });
  }

  private async refundLatePayment(orderId: string): Promise<void> {
    this.logger.warn(
      `Pagamento confirmado para a OS ${orderId} já cancelada; estorno solicitado`,
    );
    await this.events.publish(OUTBOUND_EVENTS.CANCELLED, {
      orderId,
      reason: 'Pagamento recebido após o cancelamento da OS',
      refundRequired: true,
    });
  }

  private moveTo(state: SagaState, step: SagaStep): Promise<void> {
    return this.states.save({
      ...state,
      step,
      deadlineAt: this.deadlineFor(step),
      stockReserved: step === 'COMPENSATED' ? false : state.stockReserved,
    });
  }

  private deadlineFor(step: SagaStep): Date | null {
    const timeoutMs = {
      AWAITING_QUOTE: this.timeouts.quoteMs,
      AWAITING_CUSTOMER: this.timeouts.approvalMs,
      AWAITING_PAYMENT: this.timeouts.paymentMs,
    }[step as string];
    return timeoutMs === undefined ? null : new Date(Date.now() + timeoutMs);
  }

  private ignore(type: string, orderId: string, why: string): void {
    this.metrics.eventIgnored(type);
    this.logger.warn(`Evento ${type} ignorado para a OS ${orderId}: ${why}`);
  }
}

function stockItems(order: ServiceOrder): StockItem[] {
  return order.items.flatMap((item) =>
    item.type === 'SERVICE'
      ? []
      : [
          {
            type: item.type,
            catalogItemId: item.catalogItemId,
            quantity: item.quantity,
          },
        ],
  );
}
