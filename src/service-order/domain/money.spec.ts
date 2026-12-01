import { Money } from './money';

describe('Money', () => {
  it.each([
    ['0', 0],
    ['19.9', 1990],
    ['19.90', 1990],
    [49.9, 4990],
    [0.29, 29],
    ['1.15', 115],
  ])('converte %p em centavos sem perder precisão', (value, cents) => {
    expect(Money.fromDecimal(value).cents).toBe(cents);
  });

  it.each(['', 'abc', '-1', '1.234', '1,50', NaN, Infinity, -0.01, 1e21])(
    'rejeita %p',
    (value) => {
      expect(() => Money.fromDecimal(value)).toThrow(
        'Valor monetário inválido',
      );
    },
  );

  it.each([-1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1])(
    'rejeita %p centavos',
    (cents) => {
      expect(() => Money.fromCents(cents)).toThrow('Valor monetário inválido');
    },
  );

  it('soma, multiplica e formata', () => {
    const value = Money.fromDecimal('0.10').add(Money.fromDecimal('0.20'));
    expect(value.toNumber()).toBe(0.3);
    expect(value.multiply(3).toString()).toBe('0.90');
    expect(Money.zero().toString()).toBe('0.00');
  });

  it('compara valores', () => {
    const one = Money.fromCents(1);
    expect(one.isGreaterThan(Money.zero())).toBe(true);
    expect(one.isGreaterThan(one)).toBe(false);
  });

  it('falha em vez de perder precisão na multiplicação', () => {
    expect(() => Money.fromCents(Number.MAX_SAFE_INTEGER).multiply(2)).toThrow(
      'Valor monetário inválido',
    );
  });
});
