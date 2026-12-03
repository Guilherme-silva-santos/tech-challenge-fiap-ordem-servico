import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { metrics, NodeSDK, tracing } from '@opentelemetry/sdk-node';
import { QueryRedactor } from './shared/tracing-query-redactor';

const METRICS_INTERVAL_MS =
  Number(process.env.OTEL_METRIC_EXPORT_INTERVAL) || 30_000;

const otlpHeaders = process.env.OTEL_EXPORTER_OTLP_HEADERS ?? '';
const hasUsableOtlpHeaders = !/\$\(|=\s*(,|$)/.test(otlpHeaders);
const otlpEndpoint = hasUsableOtlpHeaders
  ? process.env.OTEL_EXPORTER_OTLP_ENDPOINT
  : undefined;
const consoleTraces = process.env.OTEL_TRACES_EXPORTER === 'console';
const consoleMetrics = process.env.OTEL_METRICS_EXPORTER === 'console';
const enabled =
  process.env.OTEL_SDK_DISABLED !== 'true' &&
  (Boolean(otlpEndpoint) || consoleTraces || consoleMetrics);

const metricExporter = otlpEndpoint
  ? new OTLPMetricExporter()
  : consoleMetrics
    ? new metrics.ConsoleMetricExporter()
    : undefined;

export const otelSdk: NodeSDK | null = enabled
  ? new NodeSDK({
      serviceName: process.env.OTEL_SERVICE_NAME ?? 'service-order-service',
      spanProcessors: [
        new QueryRedactor(),
        new tracing.BatchSpanProcessor(
          otlpEndpoint
            ? new OTLPTraceExporter()
            : new tracing.ConsoleSpanExporter(),
        ),
      ],
      ...(metricExporter && {
        metricReaders: [
          new metrics.PeriodicExportingMetricReader({
            exporter: metricExporter,
            exportIntervalMillis: METRICS_INTERVAL_MS,
          }),
        ],
      }),
      instrumentations: [
        getNodeAutoInstrumentations({
          '@opentelemetry/instrumentation-fs': { enabled: false },
          '@opentelemetry/instrumentation-amqplib': { enabled: false },
        }),
      ],
    })
  : null;

otelSdk?.start();

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    void otelSdk?.shutdown().catch(() => undefined);
  });
}
