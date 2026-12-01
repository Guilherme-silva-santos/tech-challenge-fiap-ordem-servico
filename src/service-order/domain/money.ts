import { InvalidMoneyException } from './service-order.exceptions';

const DECIMAL_PATTERN = /^(\d+)(?:\.(\d{1,2}))?$/;

export class Money {
  private constructor(readonly cents: number) {}

  static zero(): Money {
    return new Money(0);
  }

  static fromCents(cents: number): Money {
    if (!Number.isSafeInteger(cents) || cents < 0) {
      throw new InvalidMoneyException(cents);
    }
    return new Money(cents);
  }

  static fromDecimal(value: string | number): Money {
    const match = DECIMAL_PATTERN.exec(String(value));
    if (!match) throw new InvalidMoneyException(value);
    const [, units, fraction = ''] = match;
    return Money.fromCents(Number(units + fraction.padEnd(2, '0')));
  }

  add(other: Money): Money {
    return Money.fromCents(this.cents + other.cents);
  }

  multiply(quantity: number): Money {
    return Money.fromCents(this.cents * quantity);
  }

  isGreaterThan(other: Money): boolean {
    return this.cents > other.cents;
  }

  toNumber(): number {
    return this.cents / 100;
  }

  toString(): string {
    return this.toNumber().toFixed(2);
  }
}
