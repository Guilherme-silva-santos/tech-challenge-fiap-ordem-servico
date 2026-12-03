export const MESSAGING_DRIVERS = ['memory', 'rabbitmq'] as const;

export type MessagingDriver = (typeof MESSAGING_DRIVERS)[number];

export class MessagingConfig {
  readonly driver: MessagingDriver;
  readonly inboundQueue: string;
  readonly exchange: string;
  readonly rabbitmqUrl: string;
  readonly prefetch: number;
  readonly maxAttempts: number;
  readonly retryDelayMs: number;
  readonly publishTimeoutMs: number;
  readonly outboxPollIntervalMs: number;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const driver = env.MESSAGING_DRIVER || 'memory';
    if (!MESSAGING_DRIVERS.includes(driver as MessagingDriver)) {
      throw new Error(`MESSAGING_DRIVER "${driver}" não suportado.`);
    }
    this.driver = driver as MessagingDriver;
    this.inboundQueue =
      env.MESSAGING_INBOUND_QUEUE || 'service-order-service.events';
    this.exchange = env.MESSAGING_EXCHANGE || 'workshop.events';
    this.rabbitmqUrl =
      this.driver === 'rabbitmq' ? readBrokerUrl(env.RABBITMQ_URL) : '';
    this.prefetch = readInteger(env, 'MESSAGING_PREFETCH', 10, 1, 1000);
    this.maxAttempts = readInteger(env, 'MESSAGING_MAX_ATTEMPTS', 5, 1, 100);
    this.retryDelayMs = readInteger(
      env,
      'MESSAGING_RETRY_DELAY_MS',
      5000,
      100,
      3_600_000,
    );
    this.publishTimeoutMs = readInteger(
      env,
      'MESSAGING_PUBLISH_TIMEOUT_MS',
      5000,
      100,
      60_000,
    );
    this.outboxPollIntervalMs = readInteger(
      env,
      'OUTBOX_POLL_INTERVAL_MS',
      1000,
      50,
      60_000,
    );
  }
}

function readBrokerUrl(value: string | undefined): string {
  if (!value) throw new Error('Defina a env RABBITMQ_URL.');
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || !['amqp:', 'amqps:'].includes(url.protocol)) {
    throw new Error('RABBITMQ_URL deve ser uma URL amqp:// ou amqps://.');
  }
  return value;
}

function readInteger(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = Number(env[name] || fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} deve ser um inteiro entre ${min} e ${max}.`);
  }
  return value;
}
