import { SagaCoordinator } from '../saga/saga-coordinator';
import { UnitOfWork } from '../ports/unit-of-work';
import type {
  ServiceOrder,
  TransitionContext,
} from '../../domain/service-order.entity';
import { ServiceOrderRepository } from '../../domain/service-order.repository';
import { loadServiceOrder } from './load-service-order';

export type ApproveQuoteInput = TransitionContext & { orderId: string };

export class ApproveQuoteUseCase {
  constructor(
    private readonly orders: ServiceOrderRepository,
    private readonly saga: SagaCoordinator,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  async execute({
    orderId,
    ...context
  }: ApproveQuoteInput): Promise<ServiceOrder> {
    this.saga.assertManualApproval();
    const order = await loadServiceOrder(this.orders, orderId);
    order.approveQuote(context);
    await this.orders.save(order);
    return order;
  }
}
