import type { ServiceOrder } from '../../domain/service-order.entity';
import { ServiceOrderRepository } from '../../domain/service-order.repository';
import { loadServiceOrder } from './load-service-order';

export class GetServiceOrderUseCase {
  constructor(private readonly orders: ServiceOrderRepository) {}

  execute(id: string): Promise<ServiceOrder> {
    return loadServiceOrder(this.orders, id);
  }
}
