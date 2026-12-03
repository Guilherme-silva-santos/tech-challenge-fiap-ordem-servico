import { Logger } from '@nestjs/common';
import { trace } from '@opentelemetry/api';
import {
  registerTestTracing,
  traceIdOf,
} from '../../../test/support/telemetry';
import { AppMetrics } from '../../observability/app-metrics';
import { createEnvelope } from '../message-envelope';
import { MessagingConfig } from '../messaging.config';
import { OutboxRelay } from './outbox-relay';
import { InMemoryOutboxStore } from './outbox.store';

const opts = { sagaId: 's', correlationId: 'c' };

describe('OutboxRelay', () => {
  let store: InMemoryOutboxStore;
  let publish: jest.Mock;
  let relay: OutboxRelay;
  let errors: jest.SpyInstance;
  let logs: jest.SpyInstance;

  beforeEach(() => {
    store = new InMemoryOutboxStore();
    publish = jest.fn().mockResolvedValue(undefined);
    relay = new OutboxRelay(
      store,
      { publish },
      new MessagingConfig({}),
      AppMetrics.disabled(),
    );
    errors = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    logs = jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  it('publica pendentes na ordem e marca como publicados', async () => {
    const a = createEnvelope('a', {}, opts);
    const b = createEnvelope('b', {}, opts);
    await store.add('q1', a);
    await store.add('q2', b);
    await relay.flush();
    expect(publish.mock.calls).toEqual([
      ['q1', a, undefined],
      ['q2', b, undefined],
    ]);
    expect(store.size).toBe(0);
  });

  it('repassa o contexto de trace guardado com a mensagem', async () => {
    registerTestTracing();
    let traceId = '';
    await trace.getTracer('test').startActiveSpan('request', async (span) => {
      traceId = span.spanContext().traceId;
      await store.add('q1', createEnvelope('a', {}, opts));
      span.end();
    });
    await relay.flush();
    const carrier = (publish.mock.calls[0] as unknown[])[2] as {
      traceparent?: string;
    };
    expect(traceIdOf(carrier.traceparent)).toBe(traceId);
  });

  it('publica mais de um lote', async () => {
    for (let i = 0; i < 120; i += 1) {
      await store.add('q', createEnvelope(`t${i}`, {}, opts));
    }
    await relay.flush();
    expect(publish).toHaveBeenCalledTimes(120);
    expect(store.size).toBe(0);
  });

  it('para no primeiro erro, mantém o restante e registra o erro uma vez', async () => {
    await store.add('q1', createEnvelope('a', {}, opts));
    await store.add('q1', createEnvelope('b', {}, opts));
    publish.mockRejectedValue(new Error('broker fora'));
    await relay.flush();
    await relay.flush();
    expect(publish).toHaveBeenCalledTimes(2);
    expect(store.size).toBe(2);
    expect(errors).toHaveBeenCalledTimes(1);
    publish.mockResolvedValue(undefined);
    await relay.flush();
    expect(store.size).toBe(0);
    expect(logs).toHaveBeenCalledWith('Publicação do outbox normalizada');
  });

  it('drena periodicamente e para no destroy', async () => {
    jest.useFakeTimers();
    try {
      await store.add('q1', createEnvelope('a', {}, opts));
      relay.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(1000);
      expect(publish).toHaveBeenCalledTimes(1);
      await relay.onModuleDestroy();
      await store.add('q1', createEnvelope('b', {}, opts));
      await jest.advanceTimersByTimeAsync(5000);
      expect(publish).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('flush concorrente espera o em andamento', async () => {
    await store.add('q1', createEnvelope('a', {}, opts));
    await Promise.all([relay.flush(), relay.flush()]);
    expect(publish).toHaveBeenCalledTimes(1);
  });
});
