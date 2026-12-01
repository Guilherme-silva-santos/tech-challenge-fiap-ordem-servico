export type MessagingDriver = 'memory';

export class MessagingConfig {
  readonly driver: MessagingDriver;
  readonly inboundQueue: string;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const driver = env.MESSAGING_DRIVER || 'memory';
    if (driver !== 'memory') {
      throw new Error(`MESSAGING_DRIVER "${driver}" não suportado.`);
    }
    this.driver = driver;
    this.inboundQueue =
      env.MESSAGING_INBOUND_QUEUE || 'service-order-service.events';
  }
}
