import { createTestMetrics } from '../../../../test/support/telemetry';
import { OtelSagaMetrics } from './otel-saga-metrics';

describe('OtelSagaMetrics', () => {
  it('repassa para as métricas da aplicação', async () => {
    const { metrics, read } = createTestMetrics();
    const saga = new OtelSagaMetrics(metrics);
    saga.eventApplied('quote.sent');
    saga.eventIgnored('quote.sent');
    saga.eventDeferred('quote.sent');
    saga.compensated('manual');
    expect(await read('saga.events')).toHaveLength(3);
    expect(await read('saga.compensations')).toEqual([
      { attributes: { trigger: 'manual' }, value: 1 },
    ]);
  });
});
