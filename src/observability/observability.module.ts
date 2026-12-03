import { Global, Module } from '@nestjs/common';
import { metrics } from '@opentelemetry/api';
import { AppMetrics } from './app-metrics';

export const METER_NAME = 'service-order-service';

@Global()
@Module({
  providers: [
    {
      provide: AppMetrics,
      useFactory: () => new AppMetrics(metrics.getMeter(METER_NAME)),
    },
  ],
  exports: [AppMetrics],
})
export class ObservabilityModule {}
