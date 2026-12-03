import assert from 'node:assert/strict';
import { Given, Then, When } from '@cucumber/cucumber';
import { eventually } from '../../support/saga-harness';
import type { ServiceOrderWorld } from '../support/world';

const CATALOG_NAMES = ['Filtro', 'Troca de óleo'];

const STEP_EVENTS: Record<string, string[]> = {
  orçamento: ['diagnosis.completed'],
  'resposta do cliente': ['diagnosis.completed', 'quote.sent'],
  pagamento: ['diagnosis.completed', 'quote.sent', 'quote.approved'],
  execução: [
    'diagnosis.completed',
    'quote.sent',
    'quote.approved',
    'payment.confirmed',
  ],
};

const STEP_STATUS: Record<string, string> = {
  orçamento: 'aguardando_aprovacao',
  'resposta do cliente': 'aguardando_aprovacao',
  pagamento: 'aguardando_aprovacao',
  execução: 'em_execucao',
};

type Payload = Record<string, unknown>;

async function payloadOf(world: ServiceOrderWorld, type: string) {
  const event = await world.harness.received(world.orderId, type);
  return event.payload as Payload;
}

async function lastCancellation(world: ServiceOrderWorld): Promise<Payload> {
  await world.harness.received(world.orderId, 'service-order.cancelled');
  const events = world.harness.seen.filter(
    (e) => e.sagaId === world.orderId && e.type === 'service-order.cancelled',
  );
  return events[events.length - 1].payload as Payload;
}

Given('que a saga está ativa', function (this: ServiceOrderWorld) {
  assert.ok(this.harness);
});

Given(
  'que o atendente abriu uma OS com {int} unidades da peça {string} e {int} serviço {string}',
  async function (
    this: ServiceOrderWorld,
    partQuantity: number,
    partName: string,
    serviceQuantity: number,
    serviceName: string,
  ) {
    assert.deepEqual([partName, serviceName], CATALOG_NAMES);
    this.orderId = await this.harness.open(partQuantity, serviceQuantity);
  },
);

Given(
  'que a OS chegou à etapa {string}',
  async function (this: ServiceOrderWorld, step: string) {
    for (const type of STEP_EVENTS[step]) {
      const { messageId } = await this.harness.emit(type, this.orderId);
      await this.harness.processed(messageId);
    }
    await this.harness.reaches(this.orderId, STEP_STATUS[step]);
    if (step !== 'orçamento') {
      const saga = await eventually(async () => {
        const state = await this.harness.prisma.serviceOrderSaga.findUnique({
          where: { orderId: this.orderId },
        });
        const expected = {
          'resposta do cliente': 'AWAITING_CUSTOMER',
          pagamento: 'AWAITING_PAYMENT',
          execução: 'IN_EXECUTION',
        }[step];
        return state?.step === expected ? state : undefined;
      });
      assert.ok(saga);
    }
  },
);

Given(
  'que o atendente cancelou a OS',
  async function (this: ServiceOrderWorld) {
    await this.harness.api('delete', `/${this.orderId}`).expect(204);
    await this.harness.received(this.orderId, 'service-order.cancelled');
  },
);

When(
  /^(?:o Billing|a Execução) publica "([^"]+)"$/,
  async function (this: ServiceOrderWorld, type: string) {
    const { messageId } = await this.harness.emit(type, this.orderId);
    this.lastMessageId = messageId;
  },
);

When(
  /^o (?:Billing|Execução) publica "([^"]+)" com o motivo "([^"]+)"$/,
  async function (this: ServiceOrderWorld, type: string, reason: string) {
    await this.harness.emit(type, this.orderId, { reason });
  },
);

When(
  'o atendente marca a OS como entregue',
  async function (this: ServiceOrderWorld) {
    await this.harness
      .api('patch', `/${this.orderId}/status`, { status: 'entregue' })
      .expect(200);
  },
);

When(
  'o atendente tenta mover a OS para {string}',
  async function (this: ServiceOrderWorld, status: string) {
    const res = await this.harness.api('patch', `/${this.orderId}/status`, {
      status,
    });
    this.lastStatus = res.status;
  },
);

When(
  'o prazo de resposta do cliente se esgota',
  async function (this: ServiceOrderWorld) {
    await this.harness.received(this.orderId, 'service-order.cancelled');
  },
);

Then(
  'o evento {string} é publicado',
  async function (this: ServiceOrderWorld, type: string) {
    assert.ok(await this.harness.received(this.orderId, type));
  },
);

Then(
  'a OS removida continua cancelada',
  async function (this: ServiceOrderWorld) {
    await this.harness.processed(this.lastMessageId);
    const order = await this.harness.prisma.serviceOrder.findUniqueOrThrow({
      where: { id: this.orderId },
    });
    assert.equal(order.status, 'CANCELLED');
    assert.ok(order.deletedAt);
  },
);

Then(
  /^a OS (?:fica|continua) "([^"]+)"$/,
  async function (this: ServiceOrderWorld, status: string) {
    await this.harness.reaches(this.orderId, status);
  },
);

Then(
  'o Billing recebe o pedido de orçamento no valor de {string}',
  async function (this: ServiceOrderWorld, total: string) {
    const payload = await payloadOf(this, 'service-order.quote-requested');
    assert.equal(payload.total, total);
    assert.equal(payload.currency, 'BRL');
  },
);

Then(
  'o estoque recebe o pedido de reserva de {int} unidades da peça {int}',
  async function (this: ServiceOrderWorld, quantity: number, partId: number) {
    const payload = await payloadOf(this, 'stock.reservation-requested');
    assert.deepEqual(payload.items, [
      { type: 'PART', catalogItemId: partId, quantity },
    ]);
  },
);

Then(
  'os itens da OS não podem mais ser alterados',
  async function (this: ServiceOrderWorld) {
    await this.harness
      .api('post', `/${this.orderId}/pecas`, { pecaId: 1, qtd: 1 })
      .expect(400);
  },
);

Then(
  'o histórico da OS é {string}',
  async function (this: ServiceOrderWorld, expected: string) {
    const res = await this.harness.api('get', `/${this.orderId}`);
    const history = (
      res.body as { historicoStatus: { statusNovo: string }[] }
    ).historicoStatus.map(({ statusNovo }) => statusNovo);
    assert.deepEqual(history, expected.split(', '));
  },
);

Then(
  'a API recusa com o status {int}',
  function (this: ServiceOrderWorld, status: number) {
    assert.equal(this.lastStatus, status);
  },
);

Then(
  /^o cancelamento publicado (pede estorno|não pede estorno|não existe)$/,
  async function (this: ServiceOrderWorld, expectation: string) {
    if (expectation === 'não existe') {
      await this.harness.received(this.orderId, 'stock.release-requested');
      assert.ok(
        !this.harness
          .typesFor(this.orderId)
          .includes('service-order.cancelled'),
      );
      return;
    }
    const payload = await lastCancellation(this);
    assert.equal(payload.refundRequired, expectation === 'pede estorno');
  },
);

Then(
  'o cancelamento publicado tem o motivo {string}',
  async function (this: ServiceOrderWorld, reason: string) {
    assert.equal((await lastCancellation(this)).reason, reason);
  },
);

Then(
  'o estoque reservado é liberado',
  async function (this: ServiceOrderWorld) {
    const payload = await payloadOf(this, 'stock.release-requested');
    assert.deepEqual(payload.items, [
      { type: 'PART', catalogItemId: 1, quantity: 2 },
    ]);
  },
);

Then(
  'o Billing recebe um pedido de estorno',
  async function (this: ServiceOrderWorld) {
    await eventually(() =>
      this.harness
        .typesFor(this.orderId)
        .filter((type) => type === 'service-order.cancelled').length === 2
        ? true
        : undefined,
    );
    const payload = await lastCancellation(this);
    assert.equal(payload.refundRequired, true);
    assert.equal(
      payload.reason,
      'Pagamento recebido após o cancelamento da OS',
    );
  },
);
