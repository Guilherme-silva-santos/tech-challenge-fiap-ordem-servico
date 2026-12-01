import type { ServiceOrder } from '../../domain/service-order.entity';
import type { ServiceOrderItemType } from '../../domain/service-order-item';
import { ServiceOrderRepository } from '../../domain/service-order.repository';
import { loadServiceOrder } from './load-service-order';

export type RemoveServiceOrderItemInput = {
  orderId: string;
  type: ServiceOrderItemType;
  catalogItemId: number;
};

export class RemoveServiceOrderItemUseCase {
  constructor(private readonly orders: ServiceOrderRepository) {}

  async execute(input: RemoveServiceOrderItemInput): Promise<ServiceOrder> {
    const order = await loadServiceOrder(this.orders, input.orderId);
    order.removeItem(input.type, input.catalogItemId);
    await this.orders.save(order);
    return order;
  }
}
