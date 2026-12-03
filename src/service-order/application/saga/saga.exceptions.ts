import { DomainException } from '../../../shared/domain/domain.exception';

export class SagaEventTooEarlyError extends Error {
  constructor(type: string, orderId: string, step: string) {
    super(
      `Evento ${type} chegou antes da hora para a OS ${orderId} (passo atual ${step}); será tentado de novo`,
    );
  }
}

export class SagaControlledTransitionException extends DomainException {
  readonly kind = 'CONFLICT' as const;

  constructor() {
    super(
      'Com a saga ativa, este status é alterado pelos eventos do Billing e da Execução',
    );
  }
}
