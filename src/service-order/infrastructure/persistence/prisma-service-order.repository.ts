import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TransactionContext } from '../../../database/transaction-context';
import type { ServiceOrder } from '../../domain/service-order.entity';
import { ServiceOrderConflictException } from '../../domain/service-order.exceptions';
import {
  ServiceOrderRepository,
  type ServiceOrderCriteria,
  type StatusHistoryEntry,
} from '../../domain/service-order.repository';
import {
  SERVICE_ORDER_INCLUDE,
  toCreateRow,
  toDomain,
  toHistoryRow,
  toItemRows,
  toMutableColumns,
} from './service-order.mapper';

const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const CONSISTENT_READ = {
  isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
};

@Injectable()
export class PrismaServiceOrderRepository extends ServiceOrderRepository {
  constructor(private readonly transactions: TransactionContext) {
    super();
  }

  async save(order: ServiceOrder): Promise<void> {
    await this.transactions.run(async () => {
      const tx = this.transactions.client();
      if (order.isNew) await this.insert(tx, order);
      else await this.update(tx, order);
      await tx.serviceOrderItem.createMany({ data: toItemRows(order) });
      await tx.serviceOrderStatusHistory.createMany({
        data: order.pendingTransitions.map((transition) =>
          toHistoryRow(order.id, transition),
        ),
      });
    });
    order.markPersisted();
  }

  async findById(id: string): Promise<ServiceOrder | null> {
    if (!UUID_PATTERN.test(id)) return null;
    const row = await this.transactions.run(
      () =>
        this.transactions.client().serviceOrder.findFirst({
          where: { id, deletedAt: null },
          include: SERVICE_ORDER_INCLUDE,
        }),
      CONSISTENT_READ,
    );
    return row && toDomain(row);
  }

  async findMany(criteria: ServiceOrderCriteria): Promise<ServiceOrder[]> {
    const rows = await this.transactions.run(
      () =>
        this.transactions.client().serviceOrder.findMany({
          where: {
            deletedAt: null,
            status: { in: [...criteria.statuses] },
            customerId: criteria.customerId,
          },
          include: SERVICE_ORDER_INCLUDE,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
      CONSISTENT_READ,
    );
    return rows.map(toDomain);
  }

  async findStatusHistory(id: string): Promise<StatusHistoryEntry[]> {
    if (!UUID_PATTERN.test(id)) return [];
    const rows = await this.transactions
      .client()
      .serviceOrderStatusHistory.findMany({
        where: { serviceOrderId: id },
        orderBy: { id: 'asc' },
      });
    return rows.map((row) => ({
      id: row.id.toString(),
      previousStatus: row.previousStatus,
      newStatus: row.newStatus,
      userId: row.userId,
      reason: row.reason,
      occurredAt: row.createdAt,
    }));
  }

  async averageExecutionTimeMs(): Promise<number> {
    const [{ average }] = await this.transactions.client().$queryRaw<
      { average: number | null }[]
    >`
      SELECT AVG(EXTRACT(EPOCH FROM finished_at - started_at) * 1000)::float8 AS average
      FROM (
        SELECT
          MIN(h.created_at) FILTER (WHERE h.new_status = 'in_execution') AS started_at,
          MIN(h.created_at) FILTER (WHERE h.new_status = 'finished') AS finished_at
        FROM service_order_status_history h
        JOIN service_orders o ON o.id = h.service_order_id
        WHERE o.deleted_at IS NULL
        GROUP BY h.service_order_id
      ) executions
    `;
    return average ?? 0;
  }

  private async insert(
    tx: Prisma.TransactionClient,
    order: ServiceOrder,
  ): Promise<void> {
    const { count } = await tx.serviceOrder.createMany({
      data: [toCreateRow(order)],
      skipDuplicates: true,
    });
    if (count === 0) throw new ServiceOrderConflictException(order.id);
  }

  private async update(
    tx: Prisma.TransactionClient,
    order: ServiceOrder,
  ): Promise<void> {
    const { count } = await tx.serviceOrder.updateMany({
      where: { id: order.id, version: order.version, deletedAt: null },
      data: toMutableColumns(order),
    });
    if (count === 0) throw new ServiceOrderConflictException(order.id);
    await tx.serviceOrderItem.deleteMany({
      where: { serviceOrderId: order.id },
    });
  }
}
