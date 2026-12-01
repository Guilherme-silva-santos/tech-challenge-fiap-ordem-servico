import type { ServiceOrder } from '../../domain/service-order.entity';
import { ServiceOrderNotFoundException } from '../../domain/service-order.exceptions';
import type { ServiceOrderRepository } from '../../domain/service-order.repository';

export async function loadServiceOrder(
  orders: ServiceOrderRepository,
  id: string,
): Promise<ServiceOrder> {
  const order = await orders.findById(id);
  if (!order) throw new ServiceOrderNotFoundException(id);
  return order;
}
