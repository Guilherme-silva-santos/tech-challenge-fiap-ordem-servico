export const WORKSHOP_API_BASE_URL_ENV = 'WORKSHOP_API_BASE_URL';

export class WorkshopConfig {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly breakerErrorPercentage: number;
  readonly breakerMinimumCalls: number;
  readonly breakerResetMs: number;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.baseUrl = readBaseUrl(env);
    this.timeoutMs = readInteger(env, 'WORKSHOP_API_TIMEOUT_MS', 3000, 60_000);
    this.breakerErrorPercentage = readInteger(
      env,
      'WORKSHOP_API_BREAKER_ERROR_PERCENTAGE',
      50,
      99,
    );
    this.breakerMinimumCalls = readInteger(
      env,
      'WORKSHOP_API_BREAKER_MINIMUM_CALLS',
      3,
      1000,
    );
    this.breakerResetMs = readInteger(
      env,
      'WORKSHOP_API_BREAKER_RESET_MS',
      10_000,
      600_000,
    );
  }
}

function readBaseUrl(env: NodeJS.ProcessEnv): string {
  const value = env[WORKSHOP_API_BASE_URL_ENV];
  if (!value) throw new Error(`Defina a env ${WORKSHOP_API_BASE_URL_ENV}.`);
  const url = URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      `${WORKSHOP_API_BASE_URL_ENV} deve ser uma URL http(s) sem credenciais, query ou fragmento.`,
    );
  }
  return url.href.replace(/\/+$/, '');
}

function readInteger(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  max: number,
): number {
  const value = Number(env[name] || fallback);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} deve ser um inteiro entre 1 e ${max}.`);
  }
  return value;
}
