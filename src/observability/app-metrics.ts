import { Injectable } from '@nestjs/common';
import {
  createNoopMeter,
  type Counter,
  type Meter,
  type ObservableResult,
} from '@opentelemetry/api';

export type WorkshopOutcome =
  'success' | 'not_found' | 'rejected' | 'failure' | 'short_circuited';

export type ConsumeOutcome =
  'processed' | 'duplicate' | 'unhandled' | 'retried' | 'dead_lettered';

export type BreakerState = 'closed' | 'half_open' | 'open';

const BREAKER_STATE_VALUE: Record<BreakerState, number> = {
  closed: 0,
  half_open: 1,
  open: 2,
};

type Observation = (
  observe: (value: number, attributes?: Record<string, string>) => void,
) => void | Promise<void>;

@Injectable()
export class AppMetrics {
  private readonly workshopRequests: Counter;
  private readonly published: Counter;
  private readonly consumed: Counter;
  private readonly sagaEvents: Counter;
  private readonly sagaCompensations: Counter;

  constructor(private readonly meter: Meter) {
    this.workshopRequests = meter.createCounter('workshop.requests', {
      description: 'Consultas ao monolito por recurso e resultado',
    });
    this.published = meter.createCounter('messaging.messages.published', {
      description: 'Mensagens publicadas com confirmação do broker',
    });
    this.consumed = meter.createCounter('messaging.messages.consumed', {
      description: 'Mensagens consumidas por tipo e resultado',
    });
    this.sagaEvents = meter.createCounter('saga.events', {
      description: 'Eventos da saga aplicados, ignorados ou adiados',
    });
    this.sagaCompensations = meter.createCounter('saga.compensations', {
      description: 'Compensações executadas por gatilho',
    });
  }

  static disabled(): AppMetrics {
    return new AppMetrics(createNoopMeter());
  }

  workshopRequest(resource: string, outcome: WorkshopOutcome): void {
    this.workshopRequests.add(1, { resource, outcome });
  }

  messagePublished(type: string): void {
    this.published.add(1, { type });
  }

  messageConsumed(type: string, outcome: ConsumeOutcome): void {
    this.consumed.add(1, { type, outcome });
  }

  sagaEvent(type: string, result: 'applied' | 'ignored' | 'deferred'): void {
    this.sagaEvents.add(1, { type, result });
  }

  sagaCompensation(trigger: string): void {
    this.sagaCompensations.add(1, { trigger });
  }

  observeBreakers(states: () => Map<string, BreakerState>): void {
    this.gauge(
      'workshop.circuit_breaker.state',
      'Estado do circuit breaker: 0 fechado, 1 em teste, 2 aberto',
      (observe) =>
        states().forEach((state, resource) =>
          observe(BREAKER_STATE_VALUE[state], { resource }),
        ),
    );
  }

  observeOutboxPending(count: () => Promise<number>): void {
    this.gauge(
      'messaging.outbox.pending',
      'Mensagens do outbox ainda não publicadas',
      async (observe) => observe(await count()),
    );
  }

  private gauge(name: string, description: string, observation: Observation) {
    this.meter
      .createObservableGauge(name, { description })
      .addCallback(async (result: ObservableResult) => {
        try {
          await observation((value, attributes) =>
            result.observe(value, attributes),
          );
        } catch {
          return;
        }
      });
  }
}
