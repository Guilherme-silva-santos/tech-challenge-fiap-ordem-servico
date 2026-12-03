import { DomainException } from '../../../shared/domain/domain.exception';

export class SagaControlledTransitionException extends DomainException {
  readonly kind = 'CONFLICT' as const;

  constructor() {
    super(
      'Com a saga ativa, este status é alterado pelos eventos do Billing e da Execução',
    );
  }
}
