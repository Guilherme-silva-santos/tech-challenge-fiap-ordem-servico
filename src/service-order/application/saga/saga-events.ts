import type { ServiceOrderItemType } from '../../domain/service-order-item';

export const OUTBOUND_EVENTS = {
  OPENED: 'service-order.opened',
  QUOTE_REQUESTED: 'service-order.quote-requested',
  CANCELLED: 'service-order.cancelled',
  STOCK_RESERVATION_REQUESTED: 'stock.reservation-requested',
  STOCK_RELEASE_REQUESTED: 'stock.release-requested',
} as const;

export const INBOUND_EVENTS = {
  DIAGNOSIS_STARTED: 'diagnosis.started',
  DIAGNOSIS_COMPLETED: 'diagnosis.completed',
  DIAGNOSIS_FAILED: 'diagnosis.failed',
  QUOTE_SENT: 'quote.sent',
  QUOTE_APPROVED: 'quote.approved',
  QUOTE_REJECTED: 'quote.rejected',
  QUOTE_FAILED: 'quote.failed',
  PAYMENT_CONFIRMED: 'payment.confirmed',
  PAYMENT_FAILED: 'payment.failed',
  EXECUTION_COMPLETED: 'execution.completed',
  EXECUTION_FAILED: 'execution.failed',
} as const;

export type OutboundEventType =
  (typeof OUTBOUND_EVENTS)[keyof typeof OUTBOUND_EVENTS];
export type InboundEventType =
  (typeof INBOUND_EVENTS)[keyof typeof INBOUND_EVENTS];

export type InboundSagaEvent = {
  type: InboundEventType;
  orderId: string;
  reason?: string;
};

export type StockItem = {
  type: Exclude<ServiceOrderItemType, 'SERVICE'>;
  catalogItemId: number;
  quantity: number;
};

export type QuoteItem = {
  type: ServiceOrderItemType;
  catalogItemId: number;
  name: string;
  quantity: number;
  unitPrice: string;
  total: string;
};

export type OutboundPayloads = {
  [OUTBOUND_EVENTS.OPENED]: {
    orderId: string;
    mechanicId: number;
    customerId: string;
    vehicleId: string;
  };
  [OUTBOUND_EVENTS.QUOTE_REQUESTED]: {
    orderId: string;
    customer: { id: string; name: string; document: string };
    vehicle: { id: string; plate: string; brand: string; model: string };
    items: QuoteItem[];
    total: string;
    currency: 'BRL';
  };
  [OUTBOUND_EVENTS.CANCELLED]: {
    orderId: string;
    reason: string;
    refundRequired: boolean;
  };
  [OUTBOUND_EVENTS.STOCK_RESERVATION_REQUESTED]: {
    orderId: string;
    items: StockItem[];
  };
  [OUTBOUND_EVENTS.STOCK_RELEASE_REQUESTED]: {
    orderId: string;
    items: StockItem[];
  };
};
