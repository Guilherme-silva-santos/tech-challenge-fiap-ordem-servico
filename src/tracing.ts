import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { QueryRedactor } from './shared/tracing-query-redactor';
import { NodeSDK, tracing } from '@opentelemetry/sdk-node';

const otlpHeaders = process.env.OTEL_EXPORTER_OTLP_HEADERS ?? '';
const hasUsableOtlpHeaders = !/\$\(|=\s*(,|$)/.test(otlpHeaders);
const otlpEndpoint = hasUsableOtlpHeaders
  ? process.env.OTEL_EXPORTER_OTLP_ENDPOINT
  : undefined;
const consoleExporter = process.env.OTEL_TRACES_EXPORTER === 'console';
const enabled =
  process.env.OTEL_SDK_DISABLED !== 'true' &&
  (Boolean(otlpEndpoint) || consoleExporter);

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
      instrumentations: [
        getNodeAutoInstrumentations({
          '@opentelemetry/instrumentation-fs': { enabled: false },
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
