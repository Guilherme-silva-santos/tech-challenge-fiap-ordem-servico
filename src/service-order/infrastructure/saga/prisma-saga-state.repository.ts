import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../../database/transaction-context';
import type { SagaState, SagaStep } from '../../application/saga/saga-state';
import { SagaStateRepository } from '../../application/saga/saga-state.repository';

const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type SagaRow = {
  order_id: string;
  step: string;
  deadline_at: Date | null;
  stock_reserved: boolean;
};

@Injectable()
export class PrismaSagaStateRepository extends SagaStateRepository {
  constructor(private readonly transactions: TransactionContext) {
    super();
  }

  async lock(orderId: string): Promise<SagaState | null> {
    if (!UUID_PATTERN.test(orderId)) return null;
    const tx = this.transactions.client();
    await tx.$queryRaw`
      SELECT id FROM service_orders WHERE id = ${orderId}::uuid FOR UPDATE
    `;
    const [row] = await tx.$queryRaw<SagaRow[]>`
      SELECT order_id, step::text AS step, deadline_at, stock_reserved
      FROM service_order_sagas
      WHERE order_id = ${orderId}::uuid
      FOR UPDATE
    `;
    return row
      ? {
          orderId: row.order_id,
          step: row.step.toUpperCase() as SagaStep,
          deadlineAt: row.deadline_at,
          stockReserved: row.stock_reserved,
        }
      : null;
  }

  async save(state: SagaState): Promise<void> {
    const data = {
      step: state.step,
      deadlineAt: state.deadlineAt,
      stockReserved: state.stockReserved,
    };
    await this.transactions.client().serviceOrderSaga.upsert({
      where: { orderId: state.orderId },
      create: { orderId: state.orderId, ...data },
      update: data,
    });
  }

  async findExpired(now: Date, limit: number): Promise<string[]> {
    const rows = await this.transactions.client().serviceOrderSaga.findMany({
      where: {
        deadlineAt: { lte: now },
        step: { notIn: ['COMPLETED', 'COMPENSATED'] },
      },
      orderBy: { deadlineAt: 'asc' },
      take: limit,
      select: { orderId: true },
    });
    return rows.map(({ orderId }) => orderId);
  }
}
