import { Module } from '@nestjs/common';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { LoggerModule } from './libs/logger/logger.module';
import { MessagingModule } from './messaging/messaging.module';

@Module({
  imports: [
    LoggerModule,
    DatabaseModule,
    MessagingModule.forRoot(),
    HealthModule,
  ],
})
export class AppModule {}
