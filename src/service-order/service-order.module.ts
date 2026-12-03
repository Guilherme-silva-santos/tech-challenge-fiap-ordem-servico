import { Logger, Module } from '@nestjs/common';
import { MessageDispatcher } from '../messaging/message-dispatcher';
import { ObservabilityModule } from '../observability/observability.module';
import { CatalogGateway } from './application/ports/catalog.gateway';
import { RegistryGateway } from './application/ports/registry.gateway';
import { UnitOfWork } from './application/ports/unit-of-work';
import { ChoreographedSaga } from './application/saga/choreographed-saga';
import { ExpireSagaStepsUseCase } from './application/saga/expire-saga-steps.use-case';
import { HandleSagaEventUseCase } from './application/saga/handle-saga-event.use-case';
import {
  DisabledSaga,
  SagaCoordinator,
} from './application/saga/saga-coordinator';
import { SagaEventPublisher } from './application/saga/saga-event.publisher';
import { SagaMetrics } from './application/saga/saga-metrics';
import { SagaStateRepository } from './application/saga/saga-state.repository';
import { AdvanceServiceOrderStatusUseCase } from './application/use-cases/advance-service-order-status.use-case';
import { ApproveQuoteUseCase } from './application/use-cases/approve-quote.use-case';
import { CancelServiceOrderUseCase } from './application/use-cases/cancel-service-order.use-case';
import { GetAverageExecutionTimeUseCase } from './application/use-cases/get-average-execution-time.use-case';
import { GetPublicServiceOrderUseCase } from './application/use-cases/get-public-service-order.use-case';
import { GetServiceOrderUseCase } from './application/use-cases/get-service-order.use-case';
import { GetStatusHistoryUseCase } from './application/use-cases/get-status-history.use-case';
import { ListServiceOrdersUseCase } from './application/use-cases/list-service-orders.use-case';
import { OpenServiceOrderUseCase } from './application/use-cases/open-service-order.use-case';
import { RejectQuoteUseCase } from './application/use-cases/reject-quote.use-case';
import { RemoveServiceOrderItemUseCase } from './application/use-cases/remove-service-order-item.use-case';
import { RemoveServiceOrderUseCase } from './application/use-cases/remove-service-order.use-case';
import { SetServiceOrderItemUseCase } from './application/use-cases/set-service-order-item.use-case';
import { ServiceOrderRepository } from './domain/service-order.repository';
import { PublicServiceOrderController } from './infrastructure/http/public-service-order.controller';
import { ServiceOrderController } from './infrastructure/http/service-order.controller';
import { PrismaServiceOrderRepository } from './infrastructure/persistence/prisma-service-order.repository';
import { PrismaUnitOfWork } from './infrastructure/persistence/prisma-unit-of-work';
import { ContractValidator } from './infrastructure/saga/contract-validator';
import { OutboxSagaEventPublisher } from './infrastructure/saga/outbox-saga-event.publisher';
import { OtelSagaMetrics } from './infrastructure/saga/otel-saga-metrics';
import { PrismaSagaStateRepository } from './infrastructure/saga/prisma-saga-state.repository';
import { createSagaMessageHandlers } from './infrastructure/saga/saga-message-handlers';
import { SagaTimeoutScheduler } from './infrastructure/saga/saga-timeout.scheduler';
import { SagaConfig } from './infrastructure/saga/saga.config';
import { AccessTokenContext } from './infrastructure/workshop/access-token.context';
import { WorkshopApiClient } from './infrastructure/workshop/workshop-api.client';
import { WorkshopCatalogGateway } from './infrastructure/workshop/workshop-catalog.gateway';
import { WorkshopConfig } from './infrastructure/workshop/workshop.config';
import { WorkshopRegistryGateway } from './infrastructure/workshop/workshop-registry.gateway';

const QUERY_USE_CASES = [
  GetAverageExecutionTimeUseCase,
  GetPublicServiceOrderUseCase,
  GetServiceOrderUseCase,
  GetStatusHistoryUseCase,
  ListServiceOrdersUseCase,
  RejectQuoteUseCase,
  RemoveServiceOrderItemUseCase,
];

const SAGA_AWARE_USE_CASES = [
  AdvanceServiceOrderStatusUseCase,
  ApproveQuoteUseCase,
  CancelServiceOrderUseCase,
  RemoveServiceOrderUseCase,
];

const sagaLogger = new Logger('ServiceOrderSaga');

@Module({
  imports: [ObservabilityModule],
  controllers: [ServiceOrderController, PublicServiceOrderController],
  providers: [
    { provide: WorkshopConfig, useFactory: () => new WorkshopConfig() },
    { provide: SagaConfig, useFactory: () => new SagaConfig() },
    AccessTokenContext,
    WorkshopApiClient,
    ContractValidator,
    { provide: ServiceOrderRepository, useClass: PrismaServiceOrderRepository },
    { provide: RegistryGateway, useClass: WorkshopRegistryGateway },
    { provide: CatalogGateway, useClass: WorkshopCatalogGateway },
    { provide: UnitOfWork, useClass: PrismaUnitOfWork },
    { provide: SagaStateRepository, useClass: PrismaSagaStateRepository },
    { provide: SagaEventPublisher, useClass: OutboxSagaEventPublisher },
    { provide: SagaMetrics, useClass: OtelSagaMetrics },
    {
      provide: SagaCoordinator,
      useFactory: (
        config: SagaConfig,
        orders: ServiceOrderRepository,
        states: SagaStateRepository,
        events: SagaEventPublisher,
        metrics: SagaMetrics,
      ) =>
        config.enabled
          ? new ChoreographedSaga(
              orders,
              states,
              events,
              config.timeouts,
              sagaLogger,
              metrics,
            )
          : new DisabledSaga(),
      inject: [
        SagaConfig,
        ServiceOrderRepository,
        SagaStateRepository,
        SagaEventPublisher,
        SagaMetrics,
      ],
    },
    {
      provide: HandleSagaEventUseCase,
      useFactory: (saga: SagaCoordinator, unitOfWork: UnitOfWork) =>
        saga instanceof ChoreographedSaga
          ? new HandleSagaEventUseCase(saga, unitOfWork)
          : null,
      inject: [SagaCoordinator, UnitOfWork],
    },
    {
      provide: ExpireSagaStepsUseCase,
      useFactory: (
        saga: SagaCoordinator,
        states: SagaStateRepository,
        unitOfWork: UnitOfWork,
      ) =>
        saga instanceof ChoreographedSaga
          ? new ExpireSagaStepsUseCase(saga, states, unitOfWork, sagaLogger)
          : null,
      inject: [SagaCoordinator, SagaStateRepository, UnitOfWork],
    },
    {
      provide: 'SAGA_MESSAGE_HANDLERS',
      useFactory: (
        dispatcher: MessageDispatcher,
        handleEvent: HandleSagaEventUseCase | null,
        contracts: ContractValidator,
      ) => {
        if (!handleEvent) return [];
        const handlers = createSagaMessageHandlers(handleEvent, contracts);
        handlers.forEach((handler) => dispatcher.register(handler));
        return handlers;
      },
      inject: [MessageDispatcher, HandleSagaEventUseCase, ContractValidator],
    },
    {
      provide: SagaTimeoutScheduler,
      useFactory: (config: SagaConfig, expire: ExpireSagaStepsUseCase | null) =>
        new SagaTimeoutScheduler(config, expire),
      inject: [SagaConfig, ExpireSagaStepsUseCase],
    },
    ...QUERY_USE_CASES.map((UseCase) => ({
      provide: UseCase,
      useFactory: (orders: ServiceOrderRepository) => new UseCase(orders),
      inject: [ServiceOrderRepository],
    })),
    ...SAGA_AWARE_USE_CASES.map((UseCase) => ({
      provide: UseCase,
      useFactory: (
        orders: ServiceOrderRepository,
        saga: SagaCoordinator,
        unitOfWork: UnitOfWork,
      ) => new UseCase(orders, saga, unitOfWork),
      inject: [ServiceOrderRepository, SagaCoordinator, UnitOfWork],
    })),
    {
      provide: OpenServiceOrderUseCase,
      useFactory: (
        orders: ServiceOrderRepository,
        registry: RegistryGateway,
        saga: SagaCoordinator,
        unitOfWork: UnitOfWork,
      ) => new OpenServiceOrderUseCase(orders, registry, saga, unitOfWork),
      inject: [
        ServiceOrderRepository,
        RegistryGateway,
        SagaCoordinator,
        UnitOfWork,
      ],
    },
    {
      provide: SetServiceOrderItemUseCase,
      useFactory: (orders: ServiceOrderRepository, catalog: CatalogGateway) =>
        new SetServiceOrderItemUseCase(orders, catalog),
      inject: [ServiceOrderRepository, CatalogGateway],
    },
  ],
})
export class ServiceOrderModule {}
