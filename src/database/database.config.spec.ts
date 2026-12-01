import { getDatabaseUrl } from './database.config';

describe('getDatabaseUrl', () => {
  it('lê a URL do ambiente', () => {
    const url = 'postgresql://localhost/any';
    expect(getDatabaseUrl({ SERVICE_ORDER_DATABASE_URL: url })).toBe(url);
  });

  it.each([{}, { SERVICE_ORDER_DATABASE_URL: '' }])(
    'falha sem a URL: %j',
    (env) => {
      expect(() => getDatabaseUrl(env)).toThrow('SERVICE_ORDER_DATABASE_URL');
    },
  );

  it('não usa DATABASE_URL como alternativa', () => {
    expect(() =>
      getDatabaseUrl({ DATABASE_URL: 'postgresql://localhost/other' }),
    ).toThrow('SERVICE_ORDER_DATABASE_URL');
  });
});
