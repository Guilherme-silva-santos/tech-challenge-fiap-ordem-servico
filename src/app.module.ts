import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AuthModule } from './auth/auth.module';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { LoggerModule } from './libs/logger/logger.module';
import { MessagingModule } from './messaging/messaging.module';
import { ObservabilityModule } from './observability/observability.module';
import { DomainExceptionFilter } from './shared/http/domain-exception.filter';
import { ServiceOrderModule } from './service-order/service-order.module';

@Module({
  imports: [
    LoggerModule,
    ObservabilityModule,
    AuthModule,
    DatabaseModule,
    MessagingModule.forRoot({ durable: true }),
    HealthModule,
    ServiceOrderModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: DomainExceptionFilter }],
})
export class AppModule {}
