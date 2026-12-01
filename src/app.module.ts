import { Module } from '@nestjs/common';
import { HealthModule } from './health/health.module';
import { LoggerModule } from './libs/logger/logger.module';
import { MessagingModule } from './messaging/messaging.module';

@Module({
  imports: [LoggerModule, MessagingModule.forRoot(), HealthModule],
})
export class AppModule {}
