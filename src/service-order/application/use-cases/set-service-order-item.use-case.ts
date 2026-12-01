import type { ServiceOrder } from '../../domain/service-order.entity';
import {
  ServiceOrderItem,
  type ServiceOrderItemType,
} from '../../domain/service-order-item';
import {
  CatalogItemNotFoundException,
  InsufficientStockException,
} from '../../domain/service-order.exceptions';
import { ServiceOrderRepository } from '../../domain/service-order.repository';
import { CatalogGateway } from '../ports/catalog.gateway';
import { loadServiceOrder } from './load-service-order';

export type SetServiceOrderItemInput = {
  orderId: string;
  type: ServiceOrderItemType;
  catalogItemId: number;
  quantity: number;
};

export class SetServiceOrderItemUseCase {
  constructor(
    private readonly orders: ServiceOrderRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  async execute(input: SetServiceOrderItemInput): Promise<ServiceOrder> {
    const { orderId, type, catalogItemId, quantity } = input;
    const order = await loadServiceOrder(this.orders, orderId);
    order.assertItemsEditable();

    const found = await this.catalog.findItem(type, catalogItemId);
    if (!found) throw new CatalogItemNotFoundException(type, catalogItemId);

    const item = new ServiceOrderItem({
      type,
      catalogItemId,
      name: found.name,
      quantity,
      unitPrice: found.unitPrice,
    });
    const { availableStock } = found;
    if (availableStock !== null && quantity > availableStock) {
      throw new InsufficientStockException(
        type,
        found.name,
        availableStock,
        quantity,
      );
    }

    order.setItem(item);
    await this.orders.save(order);
    return order;
  }
}
