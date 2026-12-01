import {
  ServiceOrderRepository,
  type StatusHistoryEntry,
} from '../../domain/service-order.repository';
import { loadServiceOrder } from './load-service-order';

export class GetStatusHistoryUseCase {
  constructor(private readonly orders: ServiceOrderRepository) {}

  async execute(orderId: string): Promise<StatusHistoryEntry[]> {
    await loadServiceOrder(this.orders, orderId);
    return this.orders.findStatusHistory(orderId);
  }
}
