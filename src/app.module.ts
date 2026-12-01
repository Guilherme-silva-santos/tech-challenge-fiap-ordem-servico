import { Module } from '@nestjs/common';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { LoggerModule } from './libs/logger/logger.module';
import { MessagingModule } from './messaging/messaging.module';
import { ServiceOrderModule } from './service-order/service-order.module';

@Module({
  imports: [
    LoggerModule,
    DatabaseModule,
    MessagingModule.forRoot(),
    HealthModule,
    ServiceOrderModule,
  ],
})
export class AppModule {}
