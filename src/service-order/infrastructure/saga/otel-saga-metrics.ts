import { Injectable } from '@nestjs/common';
import { AppMetrics } from '../../../observability/app-metrics';
import { SagaMetrics } from '../../application/saga/saga-metrics';

@Injectable()
export class OtelSagaMetrics extends SagaMetrics {
  constructor(private readonly metrics: AppMetrics) {
    super();
  }

  eventApplied(type: string): void {
    this.metrics.sagaEvent(type, 'applied');
  }

  eventIgnored(type: string): void {
    this.metrics.sagaEvent(type, 'ignored');
  }

  eventDeferred(type: string): void {
    this.metrics.sagaEvent(type, 'deferred');
  }

  compensated(trigger: string): void {
    this.metrics.sagaCompensation(trigger);
  }
}
