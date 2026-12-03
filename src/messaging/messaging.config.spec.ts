import { MessagingConfig } from './messaging.config';

const rabbit = {
  MESSAGING_DRIVER: 'rabbitmq',
  RABBITMQ_URL: 'amqp://user:pass@broker.test:5672/vhost',
};

describe('MessagingConfig', () => {
  it.each([{}, { MESSAGING_DRIVER: '', MESSAGING_INBOUND_QUEUE: '' }])(
    'usa os defaults com %j',
    (env) => {
      expect(new MessagingConfig(env)).toEqual({
        driver: 'memory',
        inboundQueue: 'service-order-service.events',
        exchange: 'workshop.events',
        rabbitmqUrl: '',
        prefetch: 10,
        maxAttempts: 5,
        retryDelayMs: 5000,
        publishTimeoutMs: 5000,
        outboxPollIntervalMs: 1000,
      });
    },
  );

  it('lê os valores do ambiente', () => {
    expect(
      new MessagingConfig({
        ...rabbit,
        MESSAGING_INBOUND_QUEUE: 'custom.events',
        MESSAGING_EXCHANGE: 'custom.exchange',
        MESSAGING_PREFETCH: '20',
        MESSAGING_MAX_ATTEMPTS: '3',
        MESSAGING_RETRY_DELAY_MS: '1000',
        MESSAGING_PUBLISH_TIMEOUT_MS: '2000',
        OUTBOX_POLL_INTERVAL_MS: '500',
      }),
    ).toEqual({
      driver: 'rabbitmq',
      inboundQueue: 'custom.events',
      exchange: 'custom.exchange',
      rabbitmqUrl: rabbit.RABBITMQ_URL,
      prefetch: 20,
      maxAttempts: 3,
      retryDelayMs: 1000,
      publishTimeoutMs: 2000,
      outboxPollIntervalMs: 500,
    });
  });

  it('rejeita driver não suportado', () => {
    expect(() => new MessagingConfig({ MESSAGING_DRIVER: 'sqs' })).toThrow(
      'MESSAGING_DRIVER "sqs" não suportado',
    );
  });

  it.each([undefined, '', 'http://broker.test', 'broker.test'])(
    'rabbitmq exige URL amqp válida: %s',
    (url) => {
      const run = () => new MessagingConfig({ ...rabbit, RABBITMQ_URL: url });
      expect(run).toThrow('RABBITMQ_URL');
      expect(run).not.toThrow(/pass/);
    },
  );

  it.each([
    ['MESSAGING_PREFETCH', '0'],
    ['MESSAGING_MAX_ATTEMPTS', '101'],
    ['MESSAGING_RETRY_DELAY_MS', '99'],
    ['MESSAGING_PUBLISH_TIMEOUT_MS', 'abc'],
    ['OUTBOX_POLL_INTERVAL_MS', '1.5'],
  ])('recusa %s=%s', (name, value) => {
    expect(() => new MessagingConfig({ [name]: value })).toThrow(name);
  });
});
