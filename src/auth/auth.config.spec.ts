import { AuthConfig } from './auth.config';

describe('AuthConfig', () => {
  it('lê o segredo do ambiente', () => {
    expect(new AuthConfig({ JWT_ACCESS_SECRET: 'secret' }).accessSecret).toBe(
      'secret',
    );
  });

  it.each([{}, { JWT_ACCESS_SECRET: '' }, { JWT_ACCESS_SECRET: '  ' }])(
    'falha sem o segredo: %j',
    (env) => expect(() => new AuthConfig(env)).toThrow('JWT_ACCESS_SECRET'),
  );
});
