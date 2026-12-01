import { MessagingConfig } from './messaging.config';

describe('MessagingConfig', () => {
  it.each([{}, { MESSAGING_DRIVER: '', MESSAGING_INBOUND_QUEUE: '' }])(
    'usa os defaults com %j',
    (env) => {
      const config = new MessagingConfig(env);
      expect(config.driver).toBe('memory');
      expect(config.inboundQueue).toBe('service-order-service.events');
    },
  );

  it('lê a fila de entrada do ambiente', () => {
    const config = new MessagingConfig({
      MESSAGING_DRIVER: 'memory',
      MESSAGING_INBOUND_QUEUE: 'custom.events',
    });
    expect(config.inboundQueue).toBe('custom.events');
  });

  it('rejeita driver não suportado', () => {
    expect(() => new MessagingConfig({ MESSAGING_DRIVER: 'sqs' })).toThrow(
      'MESSAGING_DRIVER "sqs" não suportado',
    );
  });
});
