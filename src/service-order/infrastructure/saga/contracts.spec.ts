import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  INBOUND_EVENTS,
  OUTBOUND_EVENTS,
} from '../../application/saga/saga-events';
import { contractDocument, contractFileName } from './contract-files';
import {
  ContractValidator,
  ContractViolationError,
} from './contract-validator';
import { EVENT_CONTRACTS } from './event-contracts';

const directory = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  'contracts',
  'events',
);
const ORDER = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

describe('contratos de eventos', () => {
  const validator = new ContractValidator();

  it('há um contrato para cada evento publicado ou consumido', () => {
    expect(EVENT_CONTRACTS.map(({ type }) => type).sort()).toEqual(
      [
        ...Object.values(OUTBOUND_EVENTS),
        ...Object.values(INBOUND_EVENTS),
      ].sort(),
    );
  });

  it('os arquivos em contracts/ estão sincronizados (npm run contracts:export)', () => {
    expect(readdirSync(directory).sort()).toEqual(
      EVENT_CONTRACTS.map(contractFileName).sort(),
    );
    for (const contract of EVENT_CONTRACTS) {
      expect(
        readFileSync(join(directory, contractFileName(contract)), 'utf8'),
      ).toBe(contractDocument(contract));
    }
  });

  it.each([
    ['diagnosis.started', { orderId: ORDER }],
    ['diagnosis.failed', { orderId: ORDER, reason: 'motor' }],
    ['quote.approved', { orderId: ORDER, quoteId: 'q1', extra: true }],
    ['payment.confirmed', { orderId: ORDER, paymentId: 'p', amount: '10.00' }],
  ])('aceita %s válido, inclusive com campos extras', (type, payload) => {
    expect(() => validator.assertValid(type, 1, payload)).not.toThrow();
  });

  it.each([
    ['diagnosis.started', {}, '/ must have required property'],
    ['diagnosis.started', { orderId: 'abc' }, '/orderId must match format'],
    ['diagnosis.failed', { orderId: ORDER, reason: '' }, '/reason'],
    ['payment.confirmed', { orderId: ORDER, amount: '10' }, '/amount'],
    ['quote.sent', null, 'must be object'],
  ])('recusa %s inválido: %j', (type, payload, message) => {
    expect(() => validator.assertValid(type, 1, payload)).toThrow(message);
  });

  it('recusa versão ou tipo desconhecido', () => {
    expect(() =>
      validator.assertValid('diagnosis.started', 2, { orderId: ORDER }),
    ).toThrow(
      new ContractViolationError('contrato desconhecido: diagnosis.started v2'),
    );
    expect(() => validator.assertValid('x.y', 1, {})).toThrow(
      ContractViolationError,
    );
  });

  it('eventos publicados não aceitam campos extras', () => {
    expect(() =>
      validator.assertValid('service-order.cancelled', 1, {
        orderId: ORDER,
        reason: 'x',
        refundRequired: false,
        extra: 1,
      }),
    ).toThrow('must NOT have additional properties');
  });
});
