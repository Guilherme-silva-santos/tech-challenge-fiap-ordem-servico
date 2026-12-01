import type { ServiceOrder } from '../../domain/service-order.entity';
import {
  compareForListing,
  HIDDEN_FROM_LISTING,
  SERVICE_ORDER_STATUSES,
  type ServiceOrderStatus,
} from '../../domain/service-order-status';
import { ServiceOrderRepository } from '../../domain/service-order.repository';

export type ListServiceOrdersInput = {
  status?: ServiceOrderStatus;
  customerId?: string;
};

export class ListServiceOrdersUseCase {
  constructor(private readonly orders: ServiceOrderRepository) {}

  async execute(input: ListServiceOrdersInput = {}): Promise<ServiceOrder[]> {
    const { status, customerId } = input;
    const statuses = status
      ? [status]
      : SERVICE_ORDER_STATUSES.filter((s) => !HIDDEN_FROM_LISTING.includes(s));
    const orders = await this.orders.findMany({ statuses, customerId });
    return [...orders].sort(compareForListing);
  }
}
