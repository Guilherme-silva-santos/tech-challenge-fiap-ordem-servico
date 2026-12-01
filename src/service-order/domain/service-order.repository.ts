import type { ServiceOrder, StatusTransition } from './service-order.entity';
import type { ServiceOrderStatus } from './service-order-status';

export type ServiceOrderCriteria = {
  statuses: readonly ServiceOrderStatus[];
  customerId?: string;
};

export type StatusHistoryEntry = StatusTransition & { id: string };

export abstract class ServiceOrderRepository {
  abstract save(order: ServiceOrder): Promise<void>;
  abstract findById(id: string): Promise<ServiceOrder | null>;
  abstract findMany(criteria: ServiceOrderCriteria): Promise<ServiceOrder[]>;
  abstract findStatusHistory(id: string): Promise<StatusHistoryEntry[]>;
  abstract averageExecutionTimeMs(): Promise<number>;
}
