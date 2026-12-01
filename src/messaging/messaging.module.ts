import {
  DynamicModule,
  Global,
  Module,
  type Provider,
  type Type,
} from '@nestjs/common';
import { InMemoryMessageBus } from './adapters/in-memory/in-memory-message-bus';
import {
  InMemoryProcessedMessageStore,
  ProcessedMessageStore,
} from './idempotency/processed-message.store';
import type { MessageHandler } from './message-handler';
import { MessageDispatcher } from './message-dispatcher';
import { MessagePublisher } from './message-publisher';
import { MessagingConfig } from './messaging.config';
import { OutboxRelay } from './outbox/outbox-relay';
import { InMemoryOutboxStore, OutboxStore } from './outbox/outbox.store';

@Module({})
export class MessagingFeatureModule {}

@Global()
@Module({})
export class MessagingModule {
  static forRoot(): DynamicModule {
    const config = new MessagingConfig();
    const providers: Provider[] = [
      { provide: MessagingConfig, useValue: config },
      { provide: OutboxStore, useClass: InMemoryOutboxStore },
      {
        provide: ProcessedMessageStore,
        useClass: InMemoryProcessedMessageStore,
      },
      MessageDispatcher,
      OutboxRelay,
      InMemoryMessageBus,
      { provide: MessagePublisher, useExisting: InMemoryMessageBus },
    ];

    return {
      module: MessagingModule,
      providers,
      exports: [
        MessagingConfig,
        OutboxStore,
        ProcessedMessageStore,
        MessageDispatcher,
        MessagePublisher,
        OutboxRelay,
        InMemoryMessageBus,
      ],
    };
  }

  static forFeature(handlers: Type<MessageHandler>[]): DynamicModule {
    return {
      module: MessagingFeatureModule,
      providers: [
        ...handlers,
        {
          provide: `MESSAGE_HANDLERS_REGISTRATION_${handlers.map((h) => h.name).join('_')}`,
          useFactory: (
            dispatcher: MessageDispatcher,
            ...instances: MessageHandler[]
          ) => {
            instances.forEach((handler) => dispatcher.register(handler));
            return true;
          },
          inject: [MessageDispatcher, ...handlers],
        },
      ],
      exports: handlers,
    };
  }
}
