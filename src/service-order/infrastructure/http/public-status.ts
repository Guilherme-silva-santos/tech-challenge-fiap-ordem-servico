import {
  PUBLIC_STATUS,
  SERVICE_ORDER_STATUSES,
  type ServiceOrderStatus,
} from '../../domain/service-order-status';

export const PUBLIC_STATUSES = SERVICE_ORDER_STATUSES.map(
  (status) => PUBLIC_STATUS[status],
);

export type PublicStatus = (typeof PUBLIC_STATUSES)[number];

export function fromPublicStatus(
  value: unknown,
): ServiceOrderStatus | undefined {
  return SERVICE_ORDER_STATUSES.find(
    (status) => PUBLIC_STATUS[status] === value,
  );
}
