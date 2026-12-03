import { Module } from '@nestjs/common';
import { CatalogGateway } from './application/ports/catalog.gateway';
import { RegistryGateway } from './application/ports/registry.gateway';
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
import { AccessTokenContext } from './infrastructure/workshop/access-token.context';
import { WorkshopApiClient } from './infrastructure/workshop/workshop-api.client';
import { WorkshopCatalogGateway } from './infrastructure/workshop/workshop-catalog.gateway';
import { WorkshopConfig } from './infrastructure/workshop/workshop.config';
import { WorkshopRegistryGateway } from './infrastructure/workshop/workshop-registry.gateway';

const REPOSITORY_USE_CASES = [
  AdvanceServiceOrderStatusUseCase,
  ApproveQuoteUseCase,
  CancelServiceOrderUseCase,
  GetAverageExecutionTimeUseCase,
  GetPublicServiceOrderUseCase,
  GetServiceOrderUseCase,
  GetStatusHistoryUseCase,
  ListServiceOrdersUseCase,
  RejectQuoteUseCase,
  RemoveServiceOrderItemUseCase,
  RemoveServiceOrderUseCase,
];

@Module({
  controllers: [ServiceOrderController, PublicServiceOrderController],
  providers: [
    { provide: WorkshopConfig, useFactory: () => new WorkshopConfig() },
    AccessTokenContext,
    WorkshopApiClient,
    { provide: ServiceOrderRepository, useClass: PrismaServiceOrderRepository },
    { provide: RegistryGateway, useClass: WorkshopRegistryGateway },
    { provide: CatalogGateway, useClass: WorkshopCatalogGateway },
    ...REPOSITORY_USE_CASES.map((UseCase) => ({
      provide: UseCase,
      useFactory: (orders: ServiceOrderRepository) => new UseCase(orders),
      inject: [ServiceOrderRepository],
    })),
    {
      provide: OpenServiceOrderUseCase,
      useFactory: (orders: ServiceOrderRepository, registry: RegistryGateway) =>
        new OpenServiceOrderUseCase(orders, registry),
      inject: [ServiceOrderRepository, RegistryGateway],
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
