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

export function isBefore(step: SagaStep, steps: readonly SagaStep[]): boolean {
  const position = SAGA_STEPS.indexOf(step);
  return steps.every((candidate) => position < SAGA_STEPS.indexOf(candidate));
}

export function isTerminal(step: SagaStep): boolean {
  return step === 'COMPLETED' || step === 'COMPENSATED';
}
