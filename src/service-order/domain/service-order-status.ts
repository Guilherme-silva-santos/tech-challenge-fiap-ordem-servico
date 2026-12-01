export const SERVICE_ORDER_STATUSES = [
  'RECEIVED',
  'IN_DIAGNOSIS',
  'AWAITING_APPROVAL',
  'IN_EXECUTION',
  'FINISHED',
  'DELIVERED',
  'REJECTED',
  'CANCELLED',
] as const;

export type ServiceOrderStatus = (typeof SERVICE_ORDER_STATUSES)[number];

export const PUBLIC_STATUS = {
  RECEIVED: 'recebida',
  IN_DIAGNOSIS: 'em_diagnostico',
  AWAITING_APPROVAL: 'aguardando_aprovacao',
  IN_EXECUTION: 'em_execucao',
  FINISHED: 'finalizada',
  DELIVERED: 'entregue',
  REJECTED: 'rejeitada',
  CANCELLED: 'cancelada',
} as const satisfies Record<ServiceOrderStatus, string>;

const NEXT_STATUS: Record<ServiceOrderStatus, ServiceOrderStatus | null> = {
  RECEIVED: 'IN_DIAGNOSIS',
  IN_DIAGNOSIS: 'AWAITING_APPROVAL',
  AWAITING_APPROVAL: 'IN_EXECUTION',
  IN_EXECUTION: 'FINISHED',
  FINISHED: 'DELIVERED',
  DELIVERED: null,
  REJECTED: null,
  CANCELLED: null,
};

const LISTING_PRIORITY: Record<ServiceOrderStatus, number> = {
  IN_EXECUTION: 0,
  AWAITING_APPROVAL: 1,
  IN_DIAGNOSIS: 2,
  RECEIVED: 3,
  REJECTED: 4,
  CANCELLED: 5,
  FINISHED: 6,
  DELIVERED: 7,
};

const CANCELLABLE: readonly ServiceOrderStatus[] = [
  'RECEIVED',
  'IN_DIAGNOSIS',
  'AWAITING_APPROVAL',
  'IN_EXECUTION',
];

const EDITABLE: readonly ServiceOrderStatus[] = ['RECEIVED', 'IN_DIAGNOSIS'];

export const HIDDEN_FROM_LISTING: readonly ServiceOrderStatus[] = [
  'FINISHED',
  'DELIVERED',
];

export function nextStatusOf(
  status: ServiceOrderStatus,
): ServiceOrderStatus | null {
  return NEXT_STATUS[status];
}

export function isCancellable(status: ServiceOrderStatus): boolean {
  return CANCELLABLE.includes(status);
}

export function acceptsItemChanges(status: ServiceOrderStatus): boolean {
  return EDITABLE.includes(status);
}

type Listable = { status: ServiceOrderStatus; createdAt: Date };

export function compareForListing(a: Listable, b: Listable): number {
  return (
    LISTING_PRIORITY[a.status] - LISTING_PRIORITY[b.status] ||
    a.createdAt.getTime() - b.createdAt.getTime()
  );
}
