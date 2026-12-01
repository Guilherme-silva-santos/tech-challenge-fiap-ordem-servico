import { Money } from './money';
import {
  ServiceOrderItem,
  type ServiceOrderItemType,
} from './service-order-item';
import {
  acceptsItemChanges,
  isCancellable,
  nextStatusOf,
  type ServiceOrderStatus,
} from './service-order-status';
import {
  AmountLimitExceededException,
  EmptyServiceOrderException,
  InvalidTransitionException,
  ItemNotInServiceOrderException,
  ItemsLockedException,
  NotAwaitingApprovalException,
  NotCancellableException,
  ServiceOrderNotFoundException,
} from './service-order.exceptions';

const MAX_TOTAL = Money.fromCents(999_999_999_999);

export type MechanicSnapshot = { id: number; name: string };
export type CustomerSnapshot = { id: string; name: string; document: string };
export type VehicleSnapshot = {
  id: string;
  plate: string;
  brand: string;
  model: string;
};

export type StatusTransition = {
  previousStatus: ServiceOrderStatus | null;
  newStatus: ServiceOrderStatus;
  userId: number | null;
  reason: string | null;
  occurredAt: Date;
};

export type TransitionContext = { userId?: number; reason?: string };

type OpenProps = {
  id: string;
  mechanic: MechanicSnapshot;
  customer: CustomerSnapshot;
  vehicle: VehicleSnapshot;
  openedBy?: number;
};

type RestoreProps = Omit<OpenProps, 'openedBy'> & {
  status: ServiceOrderStatus;
  version: number;
  items: ServiceOrderItem[];
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
};

export class ServiceOrder {
  readonly id: string;
  readonly mechanic: Readonly<MechanicSnapshot>;
  readonly customer: Readonly<CustomerSnapshot>;
  readonly vehicle: Readonly<VehicleSnapshot>;
  readonly createdAt: Date;
  private currentStatus: ServiceOrderStatus;
  private currentVersion: number;
  private lastUpdatedAt: Date;
  private removedAt: Date | null;
  private readonly itemsByKey: Map<string, ServiceOrderItem>;
  private transitions: StatusTransition[] = [];

  private constructor(props: RestoreProps) {
    this.id = props.id;
    this.mechanic = { ...props.mechanic };
    this.customer = { ...props.customer };
    this.vehicle = { ...props.vehicle };
    this.createdAt = props.createdAt;
    this.currentStatus = props.status;
    this.currentVersion = props.version;
    this.lastUpdatedAt = props.updatedAt;
    this.removedAt = props.deletedAt;
    this.itemsByKey = new Map(
      props.items.map((item) => [itemKey(item.type, item.catalogItemId), item]),
    );
  }

  static open({ openedBy, ...props }: OpenProps): ServiceOrder {
    const now = new Date();
    const order = new ServiceOrder({
      ...props,
      status: 'RECEIVED',
      version: 0,
      items: [],
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
    order.transitions.push({
      previousStatus: null,
      newStatus: 'RECEIVED',
      userId: openedBy ?? null,
      reason: null,
      occurredAt: now,
    });
    return order;
  }

  static restore(props: RestoreProps): ServiceOrder {
    return new ServiceOrder(props);
  }

  get status(): ServiceOrderStatus {
    return this.currentStatus;
  }

  get version(): number {
    return this.currentVersion;
  }

  get isNew(): boolean {
    return this.currentVersion === 0;
  }

  get updatedAt(): Date {
    return this.lastUpdatedAt;
  }

  get deletedAt(): Date | null {
    return this.removedAt;
  }

  get items(): readonly ServiceOrderItem[] {
    return [...this.itemsByKey.values()];
  }

  get pendingTransitions(): readonly StatusTransition[] {
    return [...this.transitions];
  }

  total(): Money {
    return sumItems(this.itemsByKey);
  }

  itemsOfType(type: ServiceOrderItemType): readonly ServiceOrderItem[] {
    return this.items.filter((item) => item.type === type);
  }

  assertItemsEditable(): void {
    this.assertNotDeleted();
    if (!acceptsItemChanges(this.currentStatus)) {
      throw new ItemsLockedException(this.currentStatus);
    }
  }

  setItem(item: ServiceOrderItem): void {
    this.assertItemsEditable();
    const key = itemKey(item.type, item.catalogItemId);
    const updatedItems = new Map(this.itemsByKey).set(key, item);
    if (sumItems(updatedItems).isGreaterThan(MAX_TOTAL)) {
      throw new AmountLimitExceededException();
    }
    this.itemsByKey.set(key, item);
    this.touch();
  }

  removeItem(type: ServiceOrderItemType, catalogItemId: number): void {
    this.assertItemsEditable();
    if (!this.itemsByKey.delete(itemKey(type, catalogItemId))) {
      throw new ItemNotInServiceOrderException(type, catalogItemId, this.id);
    }
    this.touch();
  }

  advanceTo(target: ServiceOrderStatus, context?: TransitionContext): void {
    if (nextStatusOf(this.currentStatus) !== target) {
      throw new InvalidTransitionException(this.currentStatus);
    }
    if (target === 'AWAITING_APPROVAL' && this.itemsByKey.size === 0) {
      throw new EmptyServiceOrderException();
    }
    this.transitionTo(target, context);
  }

  approveQuote(context?: TransitionContext): void {
    this.assertAwaitingApproval();
    this.transitionTo('IN_EXECUTION', context);
  }

  rejectQuote(context?: TransitionContext): void {
    this.assertAwaitingApproval();
    this.transitionTo('REJECTED', context);
  }

  cancel(context?: TransitionContext): void {
    if (!isCancellable(this.currentStatus)) {
      throw new NotCancellableException(this.currentStatus);
    }
    this.transitionTo('CANCELLED', context);
  }

  remove(context?: TransitionContext): void {
    this.assertNotDeleted();
    if (isCancellable(this.currentStatus)) this.cancel(context);
    this.touch();
    this.removedAt = this.lastUpdatedAt;
  }

  isOwnedBy(document: string): boolean {
    const informed = normalizeDocument(document);
    return (
      informed !== '' && informed === normalizeDocument(this.customer.document)
    );
  }

  markPersisted(): void {
    this.currentVersion += 1;
    this.transitions = [];
  }

  private transitionTo(
    target: ServiceOrderStatus,
    { userId, reason }: TransitionContext = {},
  ): void {
    this.assertNotDeleted();
    this.touch();
    this.transitions.push({
      previousStatus: this.currentStatus,
      newStatus: target,
      userId: userId ?? null,
      reason: reason ?? null,
      occurredAt: this.lastUpdatedAt,
    });
    this.currentStatus = target;
  }

  private assertAwaitingApproval(): void {
    if (this.currentStatus !== 'AWAITING_APPROVAL') {
      throw new NotAwaitingApprovalException(this.currentStatus);
    }
  }

  private assertNotDeleted(): void {
    if (this.removedAt) throw new ServiceOrderNotFoundException(this.id);
  }

  private touch(): void {
    this.lastUpdatedAt = new Date();
  }
}

function itemKey(type: ServiceOrderItemType, catalogItemId: number): string {
  return `${type}:${catalogItemId}`;
}

function sumItems(items: Map<string, ServiceOrderItem>): Money {
  return [...items.values()].reduce(
    (sum, item) => sum.add(item.total()),
    Money.zero(),
  );
}

function normalizeDocument(document: string): string {
  return document.replace(/[^0-9a-z]/gi, '').toUpperCase();
}
