import { trace } from '@opentelemetry/api';
import {
  createTestMetrics,
  registerTestTracing,
  traceIdOf,
} from '../../test/support/telemetry';
import { createEnvelope } from '../messaging/message-envelope';
import { InMemoryOutboxStore } from '../messaging/outbox/outbox.store';
import { AppMetrics } from './app-metrics';
import { captureTraceContext, contextFrom } from './trace-context';

registerTestTracing();
const tracer = trace.getTracer('test');

describe('contexto de trace', () => {
  it('não captura nada fora de um span', () => {
    expect(captureTraceContext()).toBeUndefined();
  });

  it('captura e restaura o contexto de um span', () => {
    tracer.startActiveSpan('origem', (span) => {
      const carrier = captureTraceContext();
      expect(traceIdOf(carrier?.traceparent)).toBe(span.spanContext().traceId);
      expect(trace.getSpanContext(contextFrom(carrier))?.spanId).toBe(
        span.spanContext().spanId,
      );
      span.end();
    });
  });

  it.each([undefined, null, 'texto', { traceparent: 1 }])(
    'ignora carrier inválido: %j',
    (carrier) => {
      expect(trace.getSpanContext(contextFrom(carrier))).toBeUndefined();
    },
  );

  it('o outbox guarda o contexto ativo junto com a mensagem', async () => {
    const outbox = new InMemoryOutboxStore();
    let traceId = '';
    await tracer.startActiveSpan('request', async (span) => {
      traceId = span.spanContext().traceId;
      await outbox.add(
        'q',
        createEnvelope('a', {}, { sagaId: 's', correlationId: 'c' }),
      );
      span.end();
    });
    await outbox.publishPending(10, ({ traceContext }) => {
      expect(traceIdOf(traceContext?.traceparent)).toBe(traceId);
      return Promise.resolve();
    });
    expect(await outbox.countPending()).toBe(0);
  });
});

describe('AppMetrics', () => {
  it('versão desligada não falha', () => {
    const disabled = AppMetrics.disabled();
    expect(() => {
      disabled.messagePublished('a');
      disabled.messageConsumed('a', 'processed');
      disabled.workshopRequest('pecas', 'success');
      disabled.sagaEvent('a', 'applied');
      disabled.sagaCompensation('timeout');
      disabled.observeBreakers(() => new Map());
      disabled.observeOutboxPending(() => Promise.resolve(0));
    }).not.toThrow();
  });

  it('conta saga e mede o outbox, sem quebrar a coleta quando a leitura falha', async () => {
    const { metrics, read } = createTestMetrics();
    metrics.sagaEvent('quote.sent', 'applied');
    metrics.sagaEvent('quote.sent', 'ignored');
    metrics.sagaCompensation('timeout');
    let pending = Promise.resolve(3);
    metrics.observeOutboxPending(() => pending);
    expect(await read('saga.events')).toEqual([
      { attributes: { type: 'quote.sent', result: 'applied' }, value: 1 },
      { attributes: { type: 'quote.sent', result: 'ignored' }, value: 1 },
    ]);
    expect(await read('saga.compensations')).toEqual([
      { attributes: { trigger: 'timeout' }, value: 1 },
    ]);
    expect(await read('messaging.outbox.pending')).toEqual([
      { attributes: {}, value: 3 },
    ]);
    pending = Promise.reject(new Error('banco fora'));
    await expect(read('messaging.outbox.pending')).resolves.toBeInstanceOf(
      Array,
    );
  });
});
