import { SagaCoordinator } from '../saga/saga-coordinator';
import { UnitOfWork } from '../ports/unit-of-work';
import type { ServiceOrder } from '../../domain/service-order.entity';
import { ServiceOrderRepository } from '../../domain/service-order.repository';
import {
  assertCanCancel,
  cancellationReason,
  toTransitionContext,
  type CancellationInput,
} from '../actor';
import { loadServiceOrder } from './load-service-order';

export class CancelServiceOrderUseCase {
  constructor(
    private readonly orders: ServiceOrderRepository,
    private readonly saga: SagaCoordinator,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  execute(input: CancellationInput): Promise<ServiceOrder> {
    return this.unitOfWork.run(async () => {
      const order = await loadServiceOrder(this.orders, input.orderId);
      assertCanCancel(order, input.actor);
      order.cancel(toTransitionContext(input));
      await this.orders.save(order);
      await this.saga.cancelled(order, cancellationReason(input));
      return order;
    });
  }
}
