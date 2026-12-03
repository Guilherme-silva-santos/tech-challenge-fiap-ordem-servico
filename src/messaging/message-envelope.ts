import { randomUUID } from 'node:crypto';

export type MessageEnvelope<T = unknown> = {
  messageId: string;
  type: string;
  version: number;
  sagaId: string;
  correlationId: string;
  occurredAt: string;
  payload: T;
};

export type EnvelopeOptions = {
  sagaId: string;
  correlationId: string;
  version?: number;
};

export class InvalidEnvelopeError extends Error {}

const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_TEXT_LENGTH = 200;

export function createEnvelope<T>(
  type: string,
  payload: T,
  { sagaId, correlationId, version = 1 }: EnvelopeOptions,
): MessageEnvelope<T> {
  return {
    messageId: randomUUID(),
    type,
    version,
    sagaId,
    correlationId,
    occurredAt: new Date().toISOString(),
    payload,
  };
}

export function parseEnvelope(content: Buffer): MessageEnvelope {
  let value: unknown;
  try {
    value = JSON.parse(content.toString('utf8'));
  } catch {
    throw new InvalidEnvelopeError('conteúdo não é JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InvalidEnvelopeError('envelope não é um objeto');
  }
  const envelope = value as Record<string, unknown>;
  const { messageId, version, occurredAt, payload } = envelope;
  if (typeof messageId !== 'string' || !UUID_PATTERN.test(messageId)) {
    throw new InvalidEnvelopeError('messageId inválido');
  }
  for (const field of ['type', 'sagaId', 'correlationId']) {
    const text = envelope[field];
    if (typeof text !== 'string' || !text || text.length > MAX_TEXT_LENGTH) {
      throw new InvalidEnvelopeError(`${field} inválido`);
    }
  }
  if (!Number.isInteger(version) || (version as number) < 1) {
    throw new InvalidEnvelopeError('version inválida');
  }
  if (typeof occurredAt !== 'string' || Number.isNaN(Date.parse(occurredAt))) {
    throw new InvalidEnvelopeError('occurredAt inválido');
  }
  if (payload === undefined) {
    throw new InvalidEnvelopeError('payload ausente');
  }
  return envelope as MessageEnvelope;
}
