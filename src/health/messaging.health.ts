import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { MessagingConfig } from '../messaging/messaging.config';
import { MessagingStatus } from '../messaging/messaging-status';

@Injectable()
export class MessagingHealthIndicator {
  constructor(
    private readonly indicator: HealthIndicatorService,
    private readonly config: MessagingConfig,
    private readonly status: MessagingStatus,
  ) {}

  check(key = 'messaging') {
    return this.indicator.check(key).up({
      driver: this.config.driver,
      connected: this.status.isConnected(),
    });
  }
}
