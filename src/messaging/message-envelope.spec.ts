import {
  createEnvelope,
  InvalidEnvelopeError,
  parseEnvelope,
} from './message-envelope';

const valid = createEnvelope(
  'quote.approved',
  { orderId: 'x' },
  { sagaId: 's', correlationId: 'c' },
);
const encode = (value: unknown) =>
  Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));

describe('createEnvelope', () => {
  it('preenche metadados e usa version 1 por padrão', () => {
    expect(valid).toMatchObject({
      type: 'quote.approved',
      version: 1,
      sagaId: 's',
      correlationId: 'c',
      payload: { orderId: 'x' },
    });
    expect(valid.messageId).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Date(valid.occurredAt).toISOString()).toBe(valid.occurredAt);
  });

  it('aceita version explícita e gera messageId distinto', () => {
    const o = { sagaId: 's', correlationId: 'c', version: 3 };
    const a = createEnvelope('t', {}, o);
    const b = createEnvelope('t', {}, o);
    expect(a.version).toBe(3);
    expect(a.messageId).not.toBe(b.messageId);
  });
});

describe('parseEnvelope', () => {
  it('lê um envelope válido', () => {
    expect(parseEnvelope(encode(valid))).toEqual(valid);
  });

  it.each([
    ['texto', 'oops'],
    ['lista', []],
    ['nulo', null],
    ['messageId não UUID', { ...valid, messageId: 'abc' }],
    ['sem type', { ...valid, type: undefined }],
    ['type vazio', { ...valid, type: '' }],
    ['sagaId numérico', { ...valid, sagaId: 1 }],
    ['correlationId longo', { ...valid, correlationId: 'x'.repeat(201) }],
    ['version zero', { ...valid, version: 0 }],
    ['version textual', { ...valid, version: '1' }],
    ['data inválida', { ...valid, occurredAt: 'ontem' }],
    ['sem payload', { ...valid, payload: undefined }],
  ])('recusa %s', (_, value) => {
    expect(() => parseEnvelope(encode(value))).toThrow(InvalidEnvelopeError);
  });
});
