import { context, propagation, type Context } from '@opentelemetry/api';

export type TraceCarrier = Record<string, string>;

export function captureTraceContext(): TraceCarrier | undefined {
  const carrier: TraceCarrier = {};
  propagation.inject(context.active(), carrier);
  return Object.keys(carrier).length > 0 ? carrier : undefined;
}

export function contextFrom(carrier: unknown): Context {
  return propagation.extract(context.active(), toCarrier(carrier));
}

function toCarrier(value: unknown): TraceCarrier {
  if (typeof value !== 'object' || value === null) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}
