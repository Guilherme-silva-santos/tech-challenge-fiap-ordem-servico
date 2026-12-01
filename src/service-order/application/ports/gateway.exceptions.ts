import { DomainException } from '../../../shared/domain/domain.exception';

export class UpstreamUnauthorizedException extends DomainException {
  readonly kind = 'UNAUTHORIZED' as const;

  constructor() {
    super('Token de acesso não informado, inválido ou expirado');
  }
}

export class UpstreamForbiddenException extends DomainException {
  readonly kind = 'FORBIDDEN' as const;

  constructor() {
    super('Sem permissão para consultar o cadastro da oficina');
  }
}

export class UpstreamUnavailableException extends DomainException {
  readonly kind = 'UNAVAILABLE' as const;

  constructor() {
    super(
      'O cadastro da oficina está indisponível no momento. Tente novamente em instantes',
    );
  }
}
