import { Injectable } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { InMemoryMessageBus } from './adapters/in-memory/in-memory-message-bus';
import { createEnvelope, type MessageEnvelope } from './message-envelope';
import type { MessageHandler } from './message-handler';
import { MessagingConfig } from './messaging.config';
import { MessagingModule } from './messaging.module';
import { OutboxRelay } from './outbox/outbox-relay';
import { OutboxStore } from './outbox/outbox.store';

@Injectable()
class PingHandler implements MessageHandler {
  readonly type = 'ping';

  constructor(private readonly outbox: OutboxStore) {}

  async handle({ sagaId, correlationId }: MessageEnvelope): Promise<void> {
    await this.outbox.add(
      'other.events',
      createEnvelope('pong', {}, { sagaId, correlationId }),
    );
  }
}

describe('MessagingModule', () => {
  let moduleRef: TestingModule;

  beforeEach(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        MessagingModule.forRoot(),
        MessagingModule.forFeature([PingHandler]),
      ],
    }).compile();
    await moduleRef.init();
  });

  afterEach(() => moduleRef.close());

  it('entrega ao handler registrado e publica a resposta do outbox na mesma saga', async () => {
    const bus = moduleRef.get(InMemoryMessageBus);
    const { inboundQueue } = moduleRef.get(MessagingConfig);

    await bus.publish(
      inboundQueue,
      createEnvelope('ping', {}, { sagaId: 's', correlationId: 'c' }),
    );
    await moduleRef.get(OutboxRelay).flush();

    const pongs = bus.published.filter(
      ({ envelope }) => envelope.type === 'pong',
    );
    expect(pongs).toHaveLength(1);
    expect(pongs[0]).toMatchObject({
      destination: 'other.events',
      envelope: { sagaId: 's', correlationId: 'c' },
    });
  });
});
