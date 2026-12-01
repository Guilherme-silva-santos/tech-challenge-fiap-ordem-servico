import { WorkshopConfig } from './workshop.config';

const build = (env: NodeJS.ProcessEnv = {}) =>
  new WorkshopConfig({ WORKSHOP_API_BASE_URL: 'http://workshop.test', ...env });

describe('WorkshopConfig', () => {
  it('usa os valores padrão', () => {
    expect(build()).toEqual({
      baseUrl: 'http://workshop.test',
      timeoutMs: 3000,
      breakerErrorPercentage: 50,
      breakerMinimumCalls: 3,
      breakerResetMs: 10_000,
    });
  });

  it('lê os valores do ambiente e remove a barra final', () => {
    const config = build({
      WORKSHOP_API_BASE_URL: 'https://workshop.test/api/',
      WORKSHOP_API_TIMEOUT_MS: '500',
      WORKSHOP_API_BREAKER_ERROR_PERCENTAGE: '30',
      WORKSHOP_API_BREAKER_MINIMUM_CALLS: '9',
      WORKSHOP_API_BREAKER_RESET_MS: '2000',
    });
    expect(config).toEqual({
      baseUrl: 'https://workshop.test/api',
      timeoutMs: 500,
      breakerErrorPercentage: 30,
      breakerMinimumCalls: 9,
      breakerResetMs: 2000,
    });
  });

  it.each([
    '',
    'workshop',
    'ftp://workshop.test',
    'http://user@workshop.test',
    'http://:pass@workshop.test',
    'http://workshop.test?a=1',
    'http://workshop.test#a',
  ])('recusa a URL "%s" sem expor o valor', (url) => {
    expect(() => build({ WORKSHOP_API_BASE_URL: url })).toThrow(
      /^(Defina a env )?WORKSHOP_API_BASE_URL[^/]*$|http\(s\) sem credenciais/,
    );
  });

  it.each([
    ['WORKSHOP_API_TIMEOUT_MS', '0'],
    ['WORKSHOP_API_TIMEOUT_MS', '60001'],
    ['WORKSHOP_API_TIMEOUT_MS', 'abc'],
    ['WORKSHOP_API_BREAKER_ERROR_PERCENTAGE', '100'],
    ['WORKSHOP_API_BREAKER_MINIMUM_CALLS', '1.5'],
    ['WORKSHOP_API_BREAKER_RESET_MS', '-1'],
  ])('recusa %s=%s', (name, value) => {
    expect(() => build({ [name]: value })).toThrow(name);
  });
});
