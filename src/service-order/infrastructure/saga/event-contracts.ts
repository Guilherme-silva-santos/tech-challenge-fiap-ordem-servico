import {
  INBOUND_EVENTS,
  OUTBOUND_EVENTS,
} from '../../application/saga/saga-events';

type JsonSchema = Record<string, unknown>;

export type EventContract = {
  type: string;
  version: number;
  direction: 'inbound' | 'outbound';
  description: string;
  schema: JsonSchema;
};

const SCHEMA_DRAFT = 'http://json-schema.org/draft-07/schema#';
const orderId = { type: 'string', format: 'uuid' };
const money = { type: 'string', pattern: '^\\d{1,10}\\.\\d{2}$' };
const text = (maxLength: number) => ({
  type: 'string',
  minLength: 1,
  maxLength,
});
const stockItems = {
  type: 'array',
  minItems: 1,
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['type', 'catalogItemId', 'quantity'],
    properties: {
      type: { enum: ['PART', 'SUPPLY'] },
      catalogItemId: { type: 'integer', minimum: 1 },
      quantity: { type: 'integer', minimum: 1 },
    },
  },
};

function outbound(
  type: string,
  description: string,
  properties: Record<string, unknown>,
): EventContract {
  return {
    type,
    version: 1,
    direction: 'outbound',
    description,
    schema: {
      $schema: SCHEMA_DRAFT,
      $id: `${type}.v1`,
      title: type,
      type: 'object',
      additionalProperties: false,
      required: Object.keys(properties),
      properties,
    },
  };
}

function inbound(
  type: string,
  description: string,
  extra: Record<string, unknown> = {},
  required: string[] = [],
): EventContract {
  return {
    type,
    version: 1,
    direction: 'inbound',
    description,
    schema: {
      $schema: SCHEMA_DRAFT,
      $id: `${type}.v1`,
      title: type,
      type: 'object',
      required: ['orderId', ...required],
      properties: { orderId, ...extra },
    },
  };
}

const reason = { reason: text(500) };

export const EVENT_CONTRACTS: readonly EventContract[] = [
  outbound(
    OUTBOUND_EVENTS.OPENED,
    'OS aberta; a Execução pode agendar o diagnóstico',
    {
      orderId,
      mechanicId: { type: 'integer', minimum: 1 },
      customerId: text(100),
      vehicleId: text(100),
    },
  ),
  outbound(
    OUTBOUND_EVENTS.QUOTE_REQUESTED,
    'Diagnóstico concluído e itens travados; o Billing deve gerar o orçamento',
    {
      orderId,
      customer: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name', 'document'],
        properties: { id: text(100), name: text(300), document: text(30) },
      },
      vehicle: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'plate', 'brand', 'model'],
        properties: {
          id: text(100),
          plate: text(20),
          brand: text(100),
          model: text(100),
        },
      },
      items: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          additionalProperties: false,
          required: [
            'type',
            'catalogItemId',
            'name',
            'quantity',
            'unitPrice',
            'total',
          ],
          properties: {
            type: { enum: ['SERVICE', 'PART', 'SUPPLY'] },
            catalogItemId: { type: 'integer', minimum: 1 },
            name: text(300),
            quantity: { type: 'integer', minimum: 1 },
            unitPrice: money,
            total: money,
          },
        },
      },
      total: money,
      currency: { const: 'BRL' },
    },
  ),
  outbound(
    OUTBOUND_EVENTS.CANCELLED,
    'OS cancelada; refundRequired indica que o Billing deve estornar o pagamento',
    { orderId, reason: text(500), refundRequired: { type: 'boolean' } },
  ),
  outbound(
    OUTBOUND_EVENTS.STOCK_RESERVATION_REQUESTED,
    'Reserva das peças e insumos da OS',
    { orderId, items: stockItems },
  ),
  outbound(
    OUTBOUND_EVENTS.STOCK_RELEASE_REQUESTED,
    'Compensação: devolve ao estoque o que foi reservado',
    { orderId, items: stockItems },
  ),
  inbound(INBOUND_EVENTS.DIAGNOSIS_STARTED, 'Execução iniciou o diagnóstico'),
  inbound(
    INBOUND_EVENTS.DIAGNOSIS_COMPLETED,
    'Execução concluiu o diagnóstico',
  ),
  inbound(
    INBOUND_EVENTS.DIAGNOSIS_FAILED,
    'Execução não conseguiu diagnosticar',
    reason,
  ),
  inbound(INBOUND_EVENTS.QUOTE_SENT, 'Billing enviou o orçamento ao cliente', {
    quoteId: text(100),
  }),
  inbound(INBOUND_EVENTS.QUOTE_APPROVED, 'Cliente aprovou o orçamento', {
    quoteId: text(100),
  }),
  inbound(INBOUND_EVENTS.QUOTE_REJECTED, 'Cliente rejeitou o orçamento', {
    quoteId: text(100),
    ...reason,
  }),
  inbound(
    INBOUND_EVENTS.QUOTE_FAILED,
    'Billing não conseguiu gerar ou enviar o orçamento',
    reason,
  ),
  inbound(
    INBOUND_EVENTS.PAYMENT_CONFIRMED,
    'Pagamento confirmado; a execução pode começar',
    {
      paymentId: text(100),
      amount: money,
    },
  ),
  inbound(
    INBOUND_EVENTS.PAYMENT_FAILED,
    'Pagamento recusado ou expirado',
    reason,
  ),
  inbound(INBOUND_EVENTS.EXECUTION_COMPLETED, 'Execução concluiu o serviço'),
  inbound(
    INBOUND_EVENTS.EXECUTION_FAILED,
    'Execução não conseguiu concluir; exige estorno',
    reason,
  ),
];
