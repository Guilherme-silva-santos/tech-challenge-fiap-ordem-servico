import { tracing } from '@opentelemetry/sdk-node';
import { QueryRedactor } from './tracing-query-redactor';

const redact = (attributes: Record<string, string | number>) => {
  const provider = new tracing.BasicTracerProvider({
    spanProcessors: [new QueryRedactor()],
  });
  const span = provider.getTracer('test').startSpan('span', { attributes });
  return (span as unknown as tracing.ReadableSpan).attributes;
};

describe('QueryRedactor', () => {
  it.each(['http.url', 'http.target', 'url.full'])(
    'remove a query de %s',
    (name) =>
      expect(redact({ [name]: '/os/1?numDocumento=1' })).toEqual({
        [name]: '/os/1',
      }),
  );

  it('limpa url.query', () =>
    expect(redact({ 'url.query': 'numDocumento=1' })).toEqual({
      'url.query': '',
    }));

  it('preserva os demais atributos', () =>
    expect(redact({ 'db.statement': 'a = ?', 'http.url': 1 })).toEqual({
      'db.statement': 'a = ?',
      'http.url': 1,
    }));
});
