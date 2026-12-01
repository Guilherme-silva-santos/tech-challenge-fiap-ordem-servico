import type {
  ServiceOrder,
  TransitionContext,
} from '../../domain/service-order.entity';
import { ServiceOrderRepository } from '../../domain/service-order.repository';
import { loadServiceOrder } from './load-service-order';

export type RejectQuoteInput = TransitionContext & { orderId: string };

export class RejectQuoteUseCase {
  constructor(private readonly orders: ServiceOrderRepository) {}

  async execute({
    orderId,
    ...context
  }: RejectQuoteInput): Promise<ServiceOrder> {
    const order = await loadServiceOrder(this.orders, orderId);
    order.rejectQuote(context);
    await this.orders.save(order);
    return order;
  }
}
