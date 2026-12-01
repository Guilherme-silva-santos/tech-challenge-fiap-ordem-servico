import { Money } from './money';
import {
  AmountLimitExceededException,
  InvalidQuantityException,
} from './service-order.exceptions';

export type ServiceOrderItemType = 'SERVICE' | 'PART' | 'SUPPLY';

const MAX_QUANTITY = 2_147_483_647;
const MAX_UNIT_PRICE = Money.fromCents(9_999_999_999);

export type ServiceOrderItemProps = {
  type: ServiceOrderItemType;
  catalogItemId: number;
  name: string;
  quantity: number;
  unitPrice: Money;
};

export class ServiceOrderItem {
  readonly type: ServiceOrderItemType;
  readonly catalogItemId: number;
  readonly name: string;
  readonly quantity: number;
  readonly unitPrice: Money;

  constructor(props: ServiceOrderItemProps) {
    const { quantity, unitPrice } = props;
    if (
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > MAX_QUANTITY
    ) {
      throw new InvalidQuantityException(quantity);
    }
    if (unitPrice.isGreaterThan(MAX_UNIT_PRICE)) {
      throw new AmountLimitExceededException();
    }
    this.type = props.type;
    this.catalogItemId = props.catalogItemId;
    this.name = props.name;
    this.quantity = quantity;
    this.unitPrice = unitPrice;
  }

  total(): Money {
    return this.unitPrice.multiply(this.quantity);
  }
}
