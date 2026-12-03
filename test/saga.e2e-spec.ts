import {
  CUSTOMER_ID as clienteId,
  SagaHarness,
  VEHICLE_ID as veiculoId,
  eventually,
  wait,
} from './support/saga-harness';

jest.setTimeout(30_000);

describe('saga coreografada (e2e)', () => {
  const harness = new SagaHarness('saga');
  const { seen, prisma } = harness;
  const start = (env?: NodeJS.ProcessEnv) => harness.start(env);
  const api = (...args: Parameters<SagaHarness['api']>) => harness.api(...args);
  const open = (...args: Parameters<SagaHarness['open']>) =>
    harness.open(...args);
  const emit = (...args: Parameters<SagaHarness['emit']>) =>
    harness.emit(...args);
  const received = (...args: Parameters<SagaHarness['received']>) =>
    harness.received(...args);
  const typesFor = (...args: Parameters<SagaHarness['typesFor']>) =>
    harness.typesFor(...args);
  const statusOf = (...args: Parameters<SagaHarness['statusOf']>) =>
    harness.statusOf(...args);
  const reaches = (...args: Parameters<SagaHarness['reaches']>) =>
    harness.reaches(...args);

  beforeAll(() => harness.setup());
  afterEach(() => harness.stop());
  afterAll(() => harness.teardown());

  it('caminho feliz: diagnóstico, orçamento, pagamento, execução e entrega', async () => {
    await start();
    const id = await open();
    const opened = await received(id, 'service-order.opened');
    expect(opened.payload).toEqual({
      orderId: id,
      mechanicId: 7,
      customerId: clienteId,
      vehicleId: veiculoId,
    });

    await emit('diagnosis.started', id);
    await reaches(id, 'em_diagnostico');
    await emit('diagnosis.completed', id);
    await reaches(id, 'aguardando_aprovacao');
    const quote = await received(id, 'service-order.quote-requested');
    expect(quote.payload).toMatchObject({ total: '139.80', currency: 'BRL' });
    expect(quote.correlationId).toBe(`corr-${id}`);
    await received(id, 'stock.reservation-requested');
    await api('post', `/${id}/pecas`, { pecaId: 1, qtd: 1 }).expect(400);

    await emit('quote.sent', id, { quoteId: 'q1' });
    await emit('quote.approved', id, { quoteId: 'q1' });
    await emit('payment.confirmed', id, { paymentId: 'p1', amount: '139.80' });
    await reaches(id, 'em_execucao');
    await emit('execution.completed', id);
    await reaches(id, 'finalizada');
    await api('patch', `/${id}/status`, { status: 'entregue' }).expect(200);

    const { historicoStatus } = (await api('get', `/${id}`)).body as {
      historicoStatus: { statusNovo: string; usuarioId: number | null }[];
    };
    expect(
      historicoStatus.map(({ statusNovo, usuarioId }) => [
        statusNovo,
        usuarioId,
      ]),
    ).toEqual([
      ['recebida', 42],
      ['em_diagnostico', null],
      ['aguardando_aprovacao', null],
      ['em_execucao', null],
      ['finalizada', null],
      ['entregue', 42],
    ]);
    expect(
      await prisma.serviceOrderSaga.findUnique({ where: { orderId: id } }),
    ).toMatchObject({ step: 'COMPLETED', deadlineAt: null });
  });

  it('com a saga ativa, status e aprovação manuais são recusados', async () => {
    await start();
    const id = await open();
    const res = await api('patch', `/${id}/status`, {
      status: 'em_diagnostico',
    }).expect(409);
    expect(res.body).toMatchObject({
      error: 'SagaControlledTransitionException',
    });
    await api('post', `/${id}/aprovar-orcamento`).expect(409);
  });

  it('pagamento recusado cancela e libera o estoque', async () => {
    await start();
    const id = await open();
    await emit('diagnosis.completed', id);
    await reaches(id, 'aguardando_aprovacao');
    await emit('quote.sent', id);
    await emit('quote.approved', id);
    await emit('payment.failed', id, { reason: 'cartão recusado' });
    await reaches(id, 'cancelada');
    const cancelled = await received(id, 'service-order.cancelled');
    expect(cancelled.payload).toEqual({
      orderId: id,
      reason: 'Falha no pagamento: cartão recusado',
      refundRequired: false,
    });
    const release = await received(id, 'stock.release-requested');
    expect(release.payload).toEqual({
      orderId: id,
      items: [{ type: 'PART', catalogItemId: 1, quantity: 2 }],
    });
  });

  it('cliente sem resposta: o prazo expira e a OS é cancelada', async () => {
    await start({ SAGA_APPROVAL_TIMEOUT_MS: '300' });
    const id = await open();
    await emit('diagnosis.completed', id);
    await emit('quote.sent', id);
    await reaches(id, 'cancelada');
    expect(
      (await received(id, 'service-order.cancelled')).payload,
    ).toMatchObject({
      reason: 'Tempo esgotado aguardando a resposta do cliente',
      refundRequired: false,
    });
  });

  it('pagamento depois do cancelamento pede estorno', async () => {
    await start();
    const id = await open();
    await api('delete', `/${id}`).expect(204);
    await received(id, 'service-order.cancelled');
    await emit('payment.confirmed', id);
    await eventually(() =>
      typesFor(id).filter((t) => t === 'service-order.cancelled').length === 2
        ? true
        : undefined,
    );
    expect(seen.filter((e) => e.sagaId === id).at(-1)?.payload).toEqual({
      orderId: id,
      reason: 'Pagamento recebido após o cancelamento da OS',
      refundRequired: true,
    });
  });

  it('evento duplicado é processado uma vez e evento adiantado demais vai para a DLQ', async () => {
    await start();
    const id = await open();
    const early = await emit('execution.completed', id);
    const completed = await emit('diagnosis.completed', id);
    await emit('diagnosis.completed', id, {}, completed);
    await reaches(id, 'aguardando_aprovacao');
    await wait(400);
    expect(
      typesFor(id).filter((t) => t === 'service-order.quote-requested'),
    ).toHaveLength(1);
    const dead = await eventually(async () => {
      const got = await harness.broker.get(`${harness.queue}.dlq`, {
        noAck: true,
      });
      return got === false ? undefined : got;
    });
    expect(
      (JSON.parse(dead.content.toString()) as { messageId: string }).messageId,
    ).toBe(early.messageId);
    expect(String(dead.properties.headers?.['x-failure-reason'])).toContain(
      'chegou antes da hora',
    );
    expect(await prisma.processedMessage.count()).toBe(1);
  });

  it('eventos rápidos do Billing chegando fora de ordem não se perdem', async () => {
    await start();
    const id = await open();
    await emit('diagnosis.completed', id);
    await reaches(id, 'aguardando_aprovacao');
    await emit('payment.confirmed', id, { paymentId: 'p1' });
    await emit('quote.approved', id);
    await emit('quote.sent', id);
    await reaches(id, 'em_execucao');
    expect(
      await prisma.serviceOrderSaga.findUnique({ where: { orderId: id } }),
    ).toMatchObject({ step: 'IN_EXECUTION' });
  });

  it('payload fora do contrato vai direto para a DLQ', async () => {
    await start();
    const id = await open();
    await emit('quote.sent', id, { quoteId: '' });
    const dead = await eventually(async () => {
      const got = await harness.broker.get(`${harness.queue}.dlq`, {
        noAck: true,
      });
      return got === false ? undefined : got;
    });
    expect(dead.properties.headers).toMatchObject({ 'x-attempt': 1 });
    expect(String(dead.properties.headers?.['x-failure-reason'])).toContain(
      '/quoteId',
    );
  });

  it('cancelamento manual concorrente com evento compensa uma vez só', async () => {
    await start();
    const ids = await Promise.all([open(), open(), open()]);
    for (const id of ids) {
      await emit('diagnosis.completed', id);
      await reaches(id, 'aguardando_aprovacao');
    }
    const responses = await Promise.all(
      ids.map(async (id) => {
        const [res] = await Promise.all([
          api('delete', `/${id}`),
          emit('quote.failed', id, { reason: 'erro' }),
        ]);
        return res.status;
      }),
    );
    expect(responses.every((s) => [204, 409].includes(s))).toBe(true);
    for (const id of ids) {
      await received(id, 'service-order.cancelled');
      await wait(300);
      expect(
        typesFor(id).filter((t) => t === 'service-order.cancelled'),
      ).toHaveLength(1);
      expect(
        typesFor(id).filter((t) => t === 'stock.release-requested'),
      ).toHaveLength(1);
    }
  });

  it('com a saga desligada nada é publicado e o status é manual', async () => {
    await start({ SAGA_ENABLED: 'false' });
    const id = await open();
    await api('patch', `/${id}/status`, { status: 'em_diagnostico' }).expect(
      200,
    );
    await emit('diagnosis.completed', id);
    await wait(400);
    expect(await statusOf(id)).toBe('em_diagnostico');
    expect(await prisma.outboxMessage.count()).toBe(0);
    expect(await prisma.serviceOrderSaga.count()).toBe(0);
    expect(typesFor(id)).toEqual([]);
  });
});
