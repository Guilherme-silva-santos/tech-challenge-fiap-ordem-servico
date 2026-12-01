import { Money } from '../../domain/money';

export class UnexpectedResponseError extends Error {
  constructor(field: string) {
    super(`resposta inesperada no campo '${field}'`);
  }
}

export type JsonObject = Record<string, unknown>;

export function readObject(value: unknown, field = 'body'): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new UnexpectedResponseError(field);
  }
  return value as JsonObject;
}

export function readString(source: JsonObject, field: string): string {
  const value = source[field];
  if (typeof value !== 'string' || value === '') {
    throw new UnexpectedResponseError(field);
  }
  return value;
}

export function readInteger(source: JsonObject, field: string): number {
  const value = source[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new UnexpectedResponseError(field);
  }
  return value;
}

export function readMoney(source: JsonObject, field: string): Money {
  const value = source[field];
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new UnexpectedResponseError(field);
  }
  try {
    return Money.fromDecimal(value);
  } catch {
    throw new UnexpectedResponseError(field);
  }
}

export function readObjects(source: JsonObject, field: string): JsonObject[] {
  const value = source[field];
  if (!Array.isArray(value)) throw new UnexpectedResponseError(field);
  return value.map((entry) => readObject(entry, field));
}
