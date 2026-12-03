import { UnitOfWork } from '../../src/service-order/application/ports/unit-of-work';
import { DisabledSaga } from '../../src/service-order/application/saga/saga-coordinator';
import {
  CatalogGateway,
  type CatalogItem,
} from '../../src/service-order/application/ports/catalog.gateway';
import {
  RegistryGateway,
  type RegisteredCustomer,
} from '../../src/service-order/application/ports/registry.gateway';
import { Money } from '../../src/service-order/domain/money';
import {
  ServiceOrderItem,
  type ServiceOrderItemProps,
  type ServiceOrderItemType,
} from '../../src/service-order/domain/service-order-item';
import type { ServiceOrderStatus } from '../../src/service-order/domain/service-order-status';
import {
  ServiceOrder,
  type MechanicSnapshot,
} from '../../src/service-order/domain/service-order.entity';
import { ServiceOrderConflictException } from '../../src/service-order/domain/service-order.exceptions';
import {
  ServiceOrderRepository,
  type ServiceOrderCriteria,
  type StatusHistoryEntry,
} from '../../src/service-order/domain/service-order.repository';

export class ImmediateUnitOfWork extends UnitOfWork {
  run<T>(work: () => Promise<T>): Promise<T> {
    return work();
  }
}

export const sagaDeps = () =>
  [new DisabledSaga(), new ImmediateUnitOfWork()] as const;

export const mechanic = { id: 7, name: 'Maria' };
export const vehicle = {
  id: 'vehicle-1',
  plate: 'ABC1D23',
  brand: 'Fiat',
  model: 'Uno',
};
export const customer = {
  id: 'customer-1',
  name: 'Ana',
  document: '111.444.777-35',
};

type OrderOverrides = Partial<Parameters<typeof ServiceOrder.restore>[0]>;

export function buildOrder(
  status: ServiceOrderStatus = 'RECEIVED',
  overrides: OrderOverrides = {},
): ServiceOrder {
  return ServiceOrder.restore({
    id: 'order-1',
    mechanic,
    customer,
    vehicle,
    status,
    version: 1,
    items: [],
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    deletedAt: null,
    ...overrides,
  });
}

export function buildItem(
  overrides: Partial<ServiceOrderItemProps> = {},
): ServiceOrderItem {
  return new ServiceOrderItem({
    type: 'PART',
    catalogItemId: 1,
    name: 'Filtro',
    quantity: 2,
    unitPrice: Money.fromDecimal('19.90'),
    ...overrides,
  });
}

function clone(order: ServiceOrder): ServiceOrder {
  return ServiceOrder.restore({
    id: order.id,
    mechanic: order.mechanic,
    customer: order.customer,
    vehicle: order.vehicle,
    status: order.status,
    version: order.version,
    items: [...order.items],
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    deletedAt: order.deletedAt,
  });
}

export class FakeServiceOrderRepository extends ServiceOrderRepository {
  readonly stored = new Map<string, ServiceOrder>();
  readonly history = new Map<string, StatusHistoryEntry[]>();
  averageMs = 0;

  constructor(...orders: ServiceOrder[]) {
    super();
    orders.forEach((order) => this.stored.set(order.id, clone(order)));
  }

  save(order: ServiceOrder): Promise<void> {
    const currentVersion = this.stored.get(order.id)?.version ?? 0;
    if (currentVersion !== order.version) {
      return Promise.reject(new ServiceOrderConflictException(order.id));
    }
    const entries = this.history.get(order.id) ?? [];
    order.pendingTransitions.forEach((transition) =>
      entries.push({ ...transition, id: String(entries.length + 1) }),
    );
    this.history.set(order.id, entries);
    order.markPersisted();
    this.stored.set(order.id, clone(order));
    return Promise.resolve();
  }

  findById(id: string): Promise<ServiceOrder | null> {
    const order = this.stored.get(id);
    return Promise.resolve(order && !order.deletedAt ? clone(order) : null);
  }

  findMany(criteria: ServiceOrderCriteria): Promise<ServiceOrder[]> {
    return Promise.resolve(
      [...this.stored.values()].filter(
        (order) =>
          !order.deletedAt &&
          criteria.statuses.includes(order.status) &&
          (!criteria.customerId || order.customer.id === criteria.customerId),
      ),
    );
  }

  findStatusHistory(id: string): Promise<StatusHistoryEntry[]> {
    return Promise.resolve(this.history.get(id) ?? []);
  }

  averageExecutionTimeMs(): Promise<number> {
    return Promise.resolve(this.averageMs);
  }
}

export class FakeRegistryGateway extends RegistryGateway {
  mechanic: MechanicSnapshot | null = mechanic;
  customer: RegisteredCustomer | null = { ...customer, vehicles: [vehicle] };
  existingVehicles = [vehicle.id];

  findMechanic(): Promise<MechanicSnapshot | null> {
    return Promise.resolve(this.mechanic);
  }

  findCustomer(): Promise<RegisteredCustomer | null> {
    return Promise.resolve(this.customer);
  }

  vehicleExists(id: string): Promise<boolean> {
    return Promise.resolve(this.existingVehicles.includes(id));
  }
}

export class FakeCatalogGateway extends CatalogGateway {
  readonly calls: [ServiceOrderItemType, number][] = [];
  item: CatalogItem | null = {
    id: 1,
    name: 'Filtro',
    unitPrice: Money.fromDecimal('19.90'),
    availableStock: 5,
  };

  findItem(type: ServiceOrderItemType, id: number) {
    this.calls.push([type, id]);
    return Promise.resolve(this.item);
  }
}
