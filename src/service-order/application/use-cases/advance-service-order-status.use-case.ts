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
  constructor(private readonly orders: ServiceOrderRepository) {}

  async execute(input: AdvanceServiceOrderStatusInput): Promise<ServiceOrder> {
    const order = await loadServiceOrder(this.orders, input.orderId);
    order.advanceTo(input.status, { userId: input.userId });
    await this.orders.save(order);
    return order;
  }
}
