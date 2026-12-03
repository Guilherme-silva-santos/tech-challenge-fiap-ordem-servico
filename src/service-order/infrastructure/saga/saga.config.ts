import type { SagaTimeouts } from '../../application/saga/saga-state';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export class SagaConfig {
  readonly enabled: boolean;
  readonly timeouts: SagaTimeouts;
  readonly checkIntervalMs: number;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const enabled = env.SAGA_ENABLED || 'false';
    if (enabled !== 'true' && enabled !== 'false') {
      throw new Error('SAGA_ENABLED deve ser "true" ou "false".');
    }
    this.enabled = enabled === 'true';
    this.timeouts = {
      quoteMs: readDuration(env, 'SAGA_QUOTE_TIMEOUT_MS', HOUR_MS),
      approvalMs: readDuration(env, 'SAGA_APPROVAL_TIMEOUT_MS', 7 * DAY_MS),
      paymentMs: readDuration(env, 'SAGA_PAYMENT_TIMEOUT_MS', DAY_MS),
    };
    this.checkIntervalMs = readDuration(
      env,
      'SAGA_TIMEOUT_CHECK_INTERVAL_MS',
      30_000,
    );
  }
}

function readDuration(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
): number {
  const value = Number(env[name] || fallback);
  if (!Number.isInteger(value) || value < 100 || value > 90 * DAY_MS) {
    throw new Error(`${name} deve ser um inteiro entre 100 e ${90 * DAY_MS}.`);
  }
  return value;
}
