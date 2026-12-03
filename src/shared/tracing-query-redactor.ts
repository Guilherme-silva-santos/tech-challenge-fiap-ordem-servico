import { tracing } from '@opentelemetry/sdk-node';
import { stripQuery } from './http/strip-query';

const URL_ATTRIBUTES = ['http.url', 'http.target', 'url.full'];

export class QueryRedactor extends tracing.NoopSpanProcessor {
  override onStart(span: tracing.Span): void {
    URL_ATTRIBUTES.forEach((name) => {
      const value = span.attributes[name];
      if (typeof value === 'string') span.setAttribute(name, stripQuery(value));
    });
    if ('url.query' in span.attributes) span.setAttribute('url.query', '');
  }
}
