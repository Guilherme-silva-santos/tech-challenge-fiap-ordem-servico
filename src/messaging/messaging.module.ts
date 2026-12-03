import {
  DynamicModule,
  Global,
  Module,
  type Provider,
  type Type,
} from '@nestjs/common';
import { ObservabilityModule } from '../observability/observability.module';
import { InMemoryMessageBus } from './adapters/in-memory/in-memory-message-bus';
import { PrismaOutboxStore } from './adapters/prisma/prisma-outbox.store';
import { PrismaProcessedMessageStore } from './adapters/prisma/prisma-processed-message.store';
import { PrismaTransactionRunner } from './adapters/prisma/prisma-transaction-runner';
import {
  RabbitMqBroker,
  RabbitMqStatus,
} from './adapters/rabbitmq/rabbitmq-broker';
import {
  InMemoryProcessedMessageStore,
  ProcessedMessageStore,
} from './idempotency/processed-message.store';
import type { MessageHandler } from './message-handler';
import { MessageDispatcher } from './message-dispatcher';
import { MessagePublisher } from './message-publisher';
import { MessagingConfig } from './messaging.config';
import { AlwaysConnected, MessagingStatus } from './messaging-status';
import { OutboxRelay } from './outbox/outbox-relay';
import { InMemoryOutboxStore, OutboxStore } from './outbox/outbox.store';
import {
  ImmediateTransactionRunner,
  TransactionRunner,
} from './transaction/transaction-runner';

export type MessagingOptions = {
  durable?: boolean;
  config?: MessagingConfig;
};

@Module({})
export class MessagingFeatureModule {}

@Global()
@Module({})
export class MessagingModule {
  static forRoot({
    durable = false,
    config = new MessagingConfig(),
  }: MessagingOptions = {}): DynamicModule {
    const providers: Provider[] = [
      { provide: MessagingConfig, useValue: config },
      MessageDispatcher,
      OutboxRelay,
      ...(durable ? durableStores() : memoryStores()),
      ...(config.driver === 'rabbitmq'
        ? rabbitMqTransport()
        : memoryTransport()),
    ];

    return {
      module: MessagingModule,
      imports: [ObservabilityModule],
      providers,
      exports: [
        MessagingConfig,
        OutboxStore,
        ProcessedMessageStore,
        TransactionRunner,
        MessageDispatcher,
        MessagePublisher,
        MessagingStatus,
        OutboxRelay,
        config.driver === 'rabbitmq' ? RabbitMqBroker : InMemoryMessageBus,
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

function memoryStores(): Provider[] {
  return [
    { provide: OutboxStore, useClass: InMemoryOutboxStore },
    { provide: ProcessedMessageStore, useClass: InMemoryProcessedMessageStore },
    ImmediateTransactionRunner,
    { provide: TransactionRunner, useExisting: ImmediateTransactionRunner },
  ];
}

function durableStores(): Provider[] {
  return [
    { provide: OutboxStore, useClass: PrismaOutboxStore },
    { provide: ProcessedMessageStore, useClass: PrismaProcessedMessageStore },
    { provide: TransactionRunner, useClass: PrismaTransactionRunner },
  ];
}

function memoryTransport(): Provider[] {
  return [
    InMemoryMessageBus,
    { provide: MessagePublisher, useExisting: InMemoryMessageBus },
    { provide: MessagingStatus, useClass: AlwaysConnected },
  ];
}

function rabbitMqTransport(): Provider[] {
  return [
    RabbitMqBroker,
    { provide: MessagePublisher, useExisting: RabbitMqBroker },
    { provide: MessagingStatus, useClass: RabbitMqStatus },
  ];
}
