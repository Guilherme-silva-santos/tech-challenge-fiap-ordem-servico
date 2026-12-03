import { SagaCoordinator } from '../saga/saga-coordinator';
import { UnitOfWork } from '../ports/unit-of-work';
import type { ServiceOrder } from '../../domain/service-order.entity';
import type { ServiceOrderStatus } from '../../domain/service-order-status';
import { ServiceOrderRepository } from '../../domain/service-order.repository';
import { loadServiceOrder } from './load-service-order';

export type AdvanceServiceOrderStatusInput = {
  orderId: string;
  status: ServiceOrderStatus;
  userId?: number;
};

export class AdvanceServiceOrderStatusUseCase {
  constructor(
    private readonly orders: ServiceOrderRepository,
    private readonly saga: SagaCoordinator,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  execute(input: AdvanceServiceOrderStatusInput): Promise<ServiceOrder> {
    return this.unitOfWork.run(async () => {
      const order = await loadServiceOrder(this.orders, input.orderId);
      this.saga.assertManualStatusChange(order.status, input.status);
      order.advanceTo(input.status, { userId: input.userId });
      await this.orders.save(order);
      return order;
    });
  }
}
