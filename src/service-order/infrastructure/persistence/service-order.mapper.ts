import type { Prisma } from '@prisma/client';
import { Money } from '../../domain/money';
import { ServiceOrderItem } from '../../domain/service-order-item';
import {
  ServiceOrder,
  type StatusTransition,
} from '../../domain/service-order.entity';

export const SERVICE_ORDER_INCLUDE = {
  items: { orderBy: [{ type: 'asc' }, { catalogItemId: 'asc' }] },
} satisfies Prisma.ServiceOrderInclude;

export type ServiceOrderRow = Prisma.ServiceOrderGetPayload<{
  include: typeof SERVICE_ORDER_INCLUDE;
}>;

export function toDomain(row: ServiceOrderRow): ServiceOrder {
  return ServiceOrder.restore({
    id: row.id,
    mechanic: { id: row.mechanicId, name: row.mechanicName },
    customer: {
      id: row.customerId,
      name: row.customerName,
      document: row.customerDocument,
    },
    vehicle: {
      id: row.vehicleId,
      plate: row.vehiclePlate,
      brand: row.vehicleBrand,
      model: row.vehicleModel,
    },
    status: row.status,
    version: row.version,
    items: row.items.map(
      (item) =>
        new ServiceOrderItem({
          type: item.type,
          catalogItemId: item.catalogItemId,
          name: item.name,
          quantity: item.quantity,
          unitPrice: Money.fromDecimal(item.unitPrice.toFixed(2)),
        }),
    ),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  });
}

export function toCreateRow(order: ServiceOrder) {
  return {
    id: order.id,
    mechanicId: order.mechanic.id,
    mechanicName: order.mechanic.name,
    customerId: order.customer.id,
    customerName: order.customer.name,
    customerDocument: order.customer.document,
    vehicleId: order.vehicle.id,
    vehiclePlate: order.vehicle.plate,
    vehicleBrand: order.vehicle.brand,
    vehicleModel: order.vehicle.model,
    createdAt: order.createdAt,
    ...toMutableColumns(order),
  } satisfies Prisma.ServiceOrderCreateManyInput;
}

export function toMutableColumns(order: ServiceOrder) {
  return {
    status: order.status,
    version: order.version + 1,
    totalAmount: order.total().toString(),
    updatedAt: order.updatedAt,
    deletedAt: order.deletedAt,
  };
}

export function toItemRows(
  order: ServiceOrder,
): Prisma.ServiceOrderItemCreateManyInput[] {
  return order.items.map((item) => ({
    serviceOrderId: order.id,
    type: item.type,
    catalogItemId: item.catalogItemId,
    name: item.name,
    quantity: item.quantity,
    unitPrice: item.unitPrice.toString(),
  }));
}

export function toHistoryRow(
  orderId: string,
  transition: StatusTransition,
): Prisma.ServiceOrderStatusHistoryCreateManyInput {
  return {
    serviceOrderId: orderId,
    previousStatus: transition.previousStatus,
    newStatus: transition.newStatus,
    userId: transition.userId,
    reason: transition.reason,
    createdAt: transition.occurredAt,
  };
}
