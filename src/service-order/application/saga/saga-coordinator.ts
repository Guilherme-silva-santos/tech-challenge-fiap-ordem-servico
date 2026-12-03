import type { ServiceOrder } from '../../domain/service-order.entity';
import type { ServiceOrderStatus } from '../../domain/service-order-status';

export abstract class SagaCoordinator {
  abstract readonly enabled: boolean;
  abstract opened(order: ServiceOrder): Promise<void>;
  abstract cancelled(order: ServiceOrder, reason: string): Promise<void>;
  abstract assertManualStatusChange(
    current: ServiceOrderStatus,
    target: ServiceOrderStatus,
  ): void;
  abstract assertManualApproval(): void;
}

export class DisabledSaga extends SagaCoordinator {
  readonly enabled = false;

  opened(): Promise<void> {
    return Promise.resolve();
  }

  cancelled(): Promise<void> {
    return Promise.resolve();
  }

  assertManualStatusChange(): void {}

  assertManualApproval(): void {}
}
