import type {
  ServiceOrder,
  TransitionContext,
} from '../domain/service-order.entity';
import { CancellationForbiddenException } from '../domain/service-order.exceptions';

export type Actor =
  { kind: 'SYSTEM' } | { kind: 'USER'; userId: number; isAdmin: boolean };

export type CancellationInput = {
  orderId: string;
  actor: Actor;
  reason?: string;
};

export function assertCanCancel(order: ServiceOrder, actor: Actor): void {
  if (order.status !== 'IN_EXECUTION') return;
  if (actor.kind === 'SYSTEM' || actor.isAdmin) return;
  throw new CancellationForbiddenException();
}

export function toTransitionContext({
  actor,
  reason,
}: CancellationInput): TransitionContext {
  return {
    userId: actor.kind === 'USER' ? actor.userId : undefined,
    reason,
  };
}

export function cancellationReason({
  actor,
  reason,
}: CancellationInput): string {
  if (reason) return reason;
  return actor.kind === 'USER'
    ? `Cancelada pelo usuário ${actor.userId}`
    : 'Cancelada pelo sistema';
}
