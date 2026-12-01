import type { ServiceOrder } from '../../domain/service-order.entity';
import { DocumentMismatchException } from '../../domain/service-order.exceptions';
import { ServiceOrderRepository } from '../../domain/service-order.repository';
import { loadServiceOrder } from './load-service-order';

export type GetPublicServiceOrderInput = { orderId: string; document: string };

export class GetPublicServiceOrderUseCase {
  constructor(private readonly orders: ServiceOrderRepository) {}

  async execute(input: GetPublicServiceOrderInput): Promise<ServiceOrder> {
    const order = await loadServiceOrder(this.orders, input.orderId);
    if (!order.isOwnedBy(input.document)) throw new DocumentMismatchException();
    return order;
  }
}
