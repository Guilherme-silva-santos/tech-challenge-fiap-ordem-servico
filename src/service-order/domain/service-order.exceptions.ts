import { DomainException } from '../../shared/domain/domain.exception';
import type { ServiceOrderItemType } from './service-order-item';
import {
  nextStatusOf,
  PUBLIC_STATUS,
  type ServiceOrderStatus,
} from './service-order-status';

const ITEM_LABEL: Record<ServiceOrderItemType, string> = {
  SERVICE: 'Serviço',
  PART: 'Peça',
  SUPPLY: 'Insumo',
};

abstract class NotFoundException extends DomainException {
  readonly kind = 'NOT_FOUND' as const;
}

abstract class InvalidInputException extends DomainException {
  readonly kind = 'INVALID_INPUT' as const;
}

abstract class ConflictException extends DomainException {
  readonly kind = 'CONFLICT' as const;
}

export class ServiceOrderNotFoundException extends NotFoundException {
  constructor(id: string) {
    super(`Ordem de serviço '${id}' não encontrada`);
  }
}

export class MechanicNotFoundException extends NotFoundException {
  constructor(id: number) {
    super(`Mecânico '${id}' não encontrado`);
  }
}

export class CustomerNotFoundException extends NotFoundException {
  constructor(id: string) {
    super(`Cliente '${id}' não encontrado`);
  }
}

export class VehicleNotFoundException extends NotFoundException {
  constructor(id: string) {
    super(`Veículo '${id}' não encontrado`);
  }
}

export class CatalogItemNotFoundException extends NotFoundException {
  constructor(type: ServiceOrderItemType, id: number) {
    super(`${ITEM_LABEL[type]} '${id}': item não encontrado no catálogo`);
  }
}

export class ItemNotInServiceOrderException extends NotFoundException {
  constructor(type: ServiceOrderItemType, id: number, orderId: string) {
    super(
      `${ITEM_LABEL[type]} '${id}': item não encontrado na ordem de serviço '${orderId}'`,
    );
  }
}

export class VehicleOwnershipException extends InvalidInputException {
  constructor(vehicleId: string, customerId: string) {
    super(`O veículo '${vehicleId}' não pertence ao cliente '${customerId}'`);
  }
}

export class InvalidTransitionException extends InvalidInputException {
  constructor(current: ServiceOrderStatus) {
    const next = nextStatusOf(current);
    super(
      next
        ? `Status atual é '${PUBLIC_STATUS[current]}'. Só é possível avançar para '${PUBLIC_STATUS[next]}'`
        : `Status atual é '${PUBLIC_STATUS[current]}'. Não há transição possível a partir deste status`,
    );
  }
}

export class NotAwaitingApprovalException extends InvalidInputException {
  constructor(current: ServiceOrderStatus) {
    super(
      `Só é possível aprovar ou rejeitar o orçamento quando o status é '${PUBLIC_STATUS.AWAITING_APPROVAL}'. Status atual: '${PUBLIC_STATUS[current]}'`,
    );
  }
}

export class NotCancellableException extends InvalidInputException {
  constructor(current: ServiceOrderStatus) {
    super(
      `Não é possível cancelar uma OS com status '${PUBLIC_STATUS[current]}'`,
    );
  }
}

export class EmptyServiceOrderException extends InvalidInputException {
  constructor() {
    super('Inclua ao menos um item na OS antes de solicitar a aprovação');
  }
}

export class ItemsLockedException extends InvalidInputException {
  constructor(current: ServiceOrderStatus) {
    super(
      `Não é possível alterar os itens de uma OS com status '${PUBLIC_STATUS[current]}'`,
    );
  }
}

export class InsufficientStockException extends InvalidInputException {
  constructor(
    type: ServiceOrderItemType,
    name: string,
    available: number,
    required: number,
  ) {
    super(
      `Estoque insuficiente. ${ITEM_LABEL[type]} '${name}': disponível ${available}, necessário ${required}`,
    );
  }
}

export class InvalidQuantityException extends InvalidInputException {
  constructor(quantity: number) {
    super(`Quantidade inválida: ${quantity}`);
  }
}

export class InvalidMoneyException extends InvalidInputException {
  constructor(value: string | number) {
    super(`Valor monetário inválido: ${value}`);
  }
}

export class AmountLimitExceededException extends InvalidInputException {
  constructor() {
    super('O valor excede o limite permitido');
  }
}

export class ServiceOrderConflictException extends ConflictException {
  constructor(id: string) {
    super(
      `A ordem de serviço '${id}' foi alterada por outra operação. Tente novamente`,
    );
  }
}

export class CancellationForbiddenException extends DomainException {
  readonly kind = 'FORBIDDEN' as const;

  constructor() {
    super('Somente administradores podem cancelar uma OS em execução');
  }
}

export class DocumentMismatchException extends DomainException {
  readonly kind = 'FORBIDDEN' as const;

  constructor() {
    super(
      'O documento informado não confere com o dono desta ordem de serviço',
    );
  }
}
