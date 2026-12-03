import { metrics, node, tracing } from '@opentelemetry/sdk-node';
import { AppMetrics } from '../../src/observability/app-metrics';

class CollectingReader extends metrics.MetricReader {
  protected onForceFlush(): Promise<void> {
    return Promise.resolve();
  }

  protected onShutdown(): Promise<void> {
    return Promise.resolve();
  }
}

export type DataPoint = {
  attributes: Record<string, unknown>;
  value: unknown;
};

export function createTestMetrics() {
  const reader = new CollectingReader();
  const provider = new metrics.MeterProvider({ readers: [reader] });
  const appMetrics = new AppMetrics(provider.getMeter('test'));

  const read = async (name: string): Promise<DataPoint[]> => {
    const { resourceMetrics } = await reader.collect();
    return resourceMetrics.scopeMetrics
      .flatMap(({ metrics: list }) => list)
      .filter(({ descriptor }) => descriptor.name === name)
      .flatMap(({ dataPoints }) =>
        (dataPoints as DataPoint[]).map(({ attributes, value }) => ({
          attributes,
          value,
        })),
      );
  };

  return { metrics: appMetrics, read };
}

let spans: tracing.InMemorySpanExporter | undefined;

export function registerTestTracing(): tracing.InMemorySpanExporter {
  if (spans) return spans;
  spans = new tracing.InMemorySpanExporter();
  new node.NodeTracerProvider({
    spanProcessors: [new tracing.SimpleSpanProcessor(spans)],
  }).register();
  return spans;
}

export function traceIdOf(traceparent: unknown): string | undefined {
  return typeof traceparent === 'string'
    ? traceparent.split('-')[1]
    : undefined;
}
