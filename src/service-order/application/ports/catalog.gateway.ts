import type { Money } from '../../domain/money';
import type { ServiceOrderItemType } from '../../domain/service-order-item';

export type CatalogItem = {
  id: number;
  name: string;
  unitPrice: Money;
  availableStock: number | null;
};

export abstract class CatalogGateway {
  abstract findItem(
    type: ServiceOrderItemType,
    id: number,
  ): Promise<CatalogItem | null>;
}
