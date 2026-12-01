import type { ServiceOrder } from '../../domain/service-order.entity';
import { ServiceOrderRepository } from '../../domain/service-order.repository';
import {
  assertCanCancel,
  toTransitionContext,
  type CancellationInput,
} from '../actor';
import { loadServiceOrder } from './load-service-order';

export class RemoveServiceOrderUseCase {
  constructor(private readonly orders: ServiceOrderRepository) {}

  async execute(input: CancellationInput): Promise<ServiceOrder> {
    const order = await loadServiceOrder(this.orders, input.orderId);
    assertCanCancel(order, input.actor);
    order.remove(toTransitionContext(input));
    await this.orders.save(order);
    return order;
  }
}
