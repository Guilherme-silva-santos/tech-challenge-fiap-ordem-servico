export const SAGA_STEPS = [
  'AWAITING_DIAGNOSIS',
  'IN_DIAGNOSIS',
  'AWAITING_QUOTE',
  'AWAITING_CUSTOMER',
  'AWAITING_PAYMENT',
  'IN_EXECUTION',
  'COMPLETED',
  'COMPENSATED',
] as const;

export type SagaStep = (typeof SAGA_STEPS)[number];

export type SagaState = {
  orderId: string;
  step: SagaStep;
  deadlineAt: Date | null;
  stockReserved: boolean;
};

export type SagaTimeouts = {
  quoteMs: number;
  approvalMs: number;
  paymentMs: number;
};

export function isTerminal(step: SagaStep): boolean {
  return step === 'COMPLETED' || step === 'COMPENSATED';
}
