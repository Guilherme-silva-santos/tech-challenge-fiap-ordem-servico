import { ServiceOrderStatus as PrismaStatus } from '@prisma/client';
import {
  buildItem,
  buildOrder,
  customer,
  mechanic,
  vehicle,
} from '../../../test/support/service-order-fakes';
import { Money } from './money';
import {
  PUBLIC_STATUS,
  SERVICE_ORDER_STATUSES,
  compareForListing,
  type ServiceOrderStatus,
} from './service-order-status';
import { ServiceOrder } from './service-order.entity';
import {
  AmountLimitExceededException,
  EmptyServiceOrderException,
  InvalidQuantityException,
  InvalidTransitionException,
  ItemNotInServiceOrderException,
  ItemsLockedException,
  NotAwaitingApprovalException,
  NotCancellableException,
  ServiceOrderNotFoundException,
} from './service-order.exceptions';

const all = SERVICE_ORDER_STATUSES;
const except = (...excluded: ServiceOrderStatus[]) =>
  all.filter((status) => !excluded.includes(status));

const flow: Partial<Record<ServiceOrderStatus, ServiceOrderStatus>> = {
  RECEIVED: 'IN_DIAGNOSIS',
  IN_DIAGNOSIS: 'AWAITING_APPROVAL',
  AWAITING_APPROVAL: 'IN_EXECUTION',
  IN_EXECUTION: 'FINISHED',
  FINISHED: 'DELIVERED',
};

describe('status', () => {
  it('é igual ao enum do banco', () => {
    expect([...all].sort()).toEqual(Object.values(PrismaStatus).sort());
  });

  it('tem um nome público distinto para cada valor', () => {
    expect(new Set(Object.values(PUBLIC_STATUS)).size).toBe(all.length);
  });

  it('ordena por prioridade e depois por antiguidade', () => {
    const entry = (status: ServiceOrderStatus, day: number) => ({
      status,
      createdAt: new Date(2026, 0, day),
    });
    const sorted = [
      entry('CANCELLED', 1),
      entry('REJECTED', 1),
      entry('RECEIVED', 1),
      entry('IN_DIAGNOSIS', 1),
      entry('AWAITING_APPROVAL', 1),
      entry('IN_EXECUTION', 2),
      entry('IN_EXECUTION', 1),
    ].sort(compareForListing);
    expect(sorted.map((e) => [e.status, e.createdAt.getDate()])).toEqual([
      ['IN_EXECUTION', 1],
      ['IN_EXECUTION', 2],
      ['AWAITING_APPROVAL', 1],
      ['IN_DIAGNOSIS', 1],
      ['RECEIVED', 1],
      ['REJECTED', 1],
      ['CANCELLED', 1],
    ]);
  });
});

describe('ServiceOrder', () => {
  describe('abertura', () => {
    it('nasce recebida, nova e com a transição inicial', () => {
      const order = ServiceOrder.open({
        id: 'new',
        mechanic,
        customer,
        vehicle,
        openedBy: 3,
      });
      expect(order).toMatchObject({ status: 'RECEIVED', isNew: true });
      expect(order.pendingTransitions).toEqual([
        {
          previousStatus: null,
          newStatus: 'RECEIVED',
          userId: 3,
          reason: null,
          occurredAt: order.createdAt,
        },
      ]);
    });

    it('aceita abertura sem usuário', () => {
      const order = ServiceOrder.open({
        id: 'new',
        mechanic,
        customer,
        vehicle,
      });
      expect(order.pendingTransitions[0].userId).toBeNull();
    });

    it('não é afetada por mudanças posteriores no cadastro', () => {
      const source = { ...customer };
      const order = ServiceOrder.open({
        id: 'new',
        mechanic,
        customer: source,
        vehicle,
      });
      source.name = 'Outro nome';
      expect(order.customer.name).toBe(customer.name);
    });
  });

  describe('avanço de status', () => {
    const pairs = all.flatMap((from) => all.map((to) => [from, to] as const));

    it.each(pairs)('%s -> %s', (from, to) => {
      const order = buildOrder(from, { items: [buildItem()] });
      const act = () => order.advanceTo(to, { userId: 9 });
      if (flow[from] === to) {
        act();
        expect(order.status).toBe(to);
        expect(order.pendingTransitions).toEqual([
          expect.objectContaining({
            previousStatus: from,
            newStatus: to,
            userId: 9,
          }),
        ]);
      } else {
        expect(act).toThrow(InvalidTransitionException);
        expect(order.status).toBe(from);
        expect(order.pendingTransitions).toEqual([]);
      }
    });

    it('não vai para aprovação sem itens', () => {
      const order = buildOrder('IN_DIAGNOSIS');
      expect(() => order.advanceTo('AWAITING_APPROVAL')).toThrow(
        EmptyServiceOrderException,
      );
      expect(order.status).toBe('IN_DIAGNOSIS');
      expect(order.pendingTransitions).toEqual([]);
    });

    it('não vai para aprovação depois de remover o último item', () => {
      const order = buildOrder('IN_DIAGNOSIS', { items: [buildItem()] });
      order.removeItem('PART', 1);
      expect(() => order.advanceTo('AWAITING_APPROVAL')).toThrow(
        EmptyServiceOrderException,
      );
    });

    it('usa os nomes públicos na mensagem', () => {
      expect(() => buildOrder('RECEIVED').advanceTo('FINISHED')).toThrow(
        "Status atual é 'recebida'. Só é possível avançar para 'em_diagnostico'",
      );
      expect(() => buildOrder('CANCELLED').advanceTo('RECEIVED')).toThrow(
        'Não há transição possível',
      );
    });
  });

  describe('orçamento', () => {
    it('aprova e inicia a execução', () => {
      const order = buildOrder('AWAITING_APPROVAL');
      order.approveQuote();
      expect(order.status).toBe('IN_EXECUTION');
    });

    it('rejeita guardando o motivo', () => {
      const order = buildOrder('AWAITING_APPROVAL');
      order.rejectQuote({ reason: 'caro' });
      expect(order.status).toBe('REJECTED');
      expect(order.pendingTransitions[0].reason).toBe('caro');
    });

    it.each(except('AWAITING_APPROVAL'))('não decide quando %s', (status) => {
      const order = buildOrder(status);
      expect(() => order.approveQuote()).toThrow(NotAwaitingApprovalException);
      expect(() => order.rejectQuote()).toThrow(NotAwaitingApprovalException);
      expect(order.status).toBe(status);
    });
  });

  describe('cancelamento', () => {
    const final = ['FINISHED', 'DELIVERED', 'REJECTED', 'CANCELLED'] as const;

    it.each(except(...final))('cancela quando %s', (status) => {
      const order = buildOrder(status);
      order.cancel({ reason: 'payment.failed' });
      expect(order.status).toBe('CANCELLED');
      expect(order.pendingTransitions[0]).toMatchObject({
        previousStatus: status,
        reason: 'payment.failed',
      });
    });

    it.each(final)('não cancela quando %s', (status) => {
      const order = buildOrder(status);
      expect(() => order.cancel()).toThrow(NotCancellableException);
    });

    it.each(except(...final))('remover quando %s também cancela', (status) => {
      const order = buildOrder(status);
      order.remove({ userId: 1 });
      expect(order.status).toBe('CANCELLED');
      expect(order.deletedAt).toBeInstanceOf(Date);
    });

    it.each(final)('remover quando %s preserva o status', (status) => {
      const order = buildOrder(status);
      order.remove();
      expect(order.status).toBe(status);
      expect(order.pendingTransitions).toEqual([]);
      expect(order.deletedAt).toBeInstanceOf(Date);
    });
  });

  describe('itens', () => {
    it.each(['RECEIVED', 'IN_DIAGNOSIS'] as const)(
      'aceita inclusão, troca e remoção quando %s',
      (status) => {
        const order = buildOrder(status);
        order.setItem(buildItem());
        order.setItem(buildItem({ quantity: 3 }));
        expect(order.items).toHaveLength(1);
        expect(order.total().toString()).toBe('59.70');
        order.removeItem('PART', 1);
        expect(order.items).toHaveLength(0);
      },
    );

    it.each(except('RECEIVED', 'IN_DIAGNOSIS'))(
      'bloqueia alterações quando %s',
      (status) => {
        const order = buildOrder(status, { items: [buildItem()] });
        expect(() => order.setItem(buildItem({ quantity: 9 }))).toThrow(
          ItemsLockedException,
        );
        expect(() => order.removeItem('PART', 1)).toThrow(ItemsLockedException);
        expect(order.total().toString()).toBe('39.80');
      },
    );

    it('separa itens de tipos diferentes com o mesmo id', () => {
      const order = buildOrder();
      order.setItem(buildItem());
      order.setItem(buildItem({ type: 'SUPPLY' }));
      order.removeItem('PART', 1);
      expect(order.itemsOfType('PART')).toEqual([]);
      expect(order.itemsOfType('SUPPLY')).toHaveLength(1);
    });

    it('falha ao remover item que não está na OS', () => {
      expect(() => buildOrder().removeItem('PART', 1)).toThrow(
        ItemNotInServiceOrderException,
      );
    });

    it.each([0, -1, 1.5, NaN, 2_147_483_648])(
      'rejeita quantidade %p',
      (quantity) => {
        expect(() => buildItem({ quantity })).toThrow(InvalidQuantityException);
      },
    );

    it('respeita o limite de preço do banco', () => {
      const limit = Money.fromDecimal('99999999.99');
      expect(() => buildItem({ unitPrice: limit })).not.toThrow();
      expect(() =>
        buildItem({ unitPrice: limit.add(Money.fromCents(1)) }),
      ).toThrow(AmountLimitExceededException);
    });

    it('respeita o limite de total do banco sem alterar a OS', () => {
      const order = buildOrder();
      const unitPrice = Money.fromDecimal('99999999.99');
      order.setItem(buildItem({ unitPrice, quantity: 100 }));
      expect(() =>
        order.setItem(buildItem({ unitPrice, quantity: 101 })),
      ).toThrow(AmountLimitExceededException);
      expect(order.items[0].quantity).toBe(100);
    });

    it('não expõe a coleção interna', () => {
      const order = buildOrder('RECEIVED', { items: [buildItem()] });
      (order.items as unknown[]).pop();
      expect(order.items).toHaveLength(1);
    });
  });

  it('OS removida não aceita mais operações', () => {
    const build = (status: ServiceOrderStatus) =>
      buildOrder(status, { deletedAt: new Date() });
    const actions = [
      () => build('RECEIVED').advanceTo('IN_DIAGNOSIS'),
      () => build('RECEIVED').setItem(buildItem()),
      () => build('RECEIVED').cancel(),
      () => build('RECEIVED').remove(),
      () => build('AWAITING_APPROVAL').approveQuote(),
    ];
    actions.forEach((action) =>
      expect(action).toThrow(ServiceOrderNotFoundException),
    );
  });

  describe('dono do documento', () => {
    it.each([
      ['111.444.777-35', '11144477735', true],
      ['11144477735', '111.444.777-35', true],
      ['11144477735', '11144477736', false],
      ['12.ABC.345/01DE-35', '12abc34501de35', true],
      ['12ABC34501DE35', '12XYZ34501DE35', false],
      ['11144477735', '', false],
      ['', '', false],
      ['', '...', false],
    ])('%p com %p -> %p', (document, informed, expected) => {
      const order = buildOrder('RECEIVED', {
        customer: { ...customer, document },
      });
      expect(order.isOwnedBy(informed)).toBe(expected);
    });
  });

  it('markPersisted incrementa a versão e limpa as transições', () => {
    const order = ServiceOrder.open({ id: 'new', mechanic, customer, vehicle });
    order.markPersisted();
    expect(order).toMatchObject({ version: 1, isNew: false });
    expect(order.pendingTransitions).toEqual([]);
  });

  it('atualiza updatedAt ao mudar', () => {
    const order = buildOrder();
    const before = order.updatedAt.getTime();
    order.advanceTo('IN_DIAGNOSIS');
    expect(order.updatedAt.getTime()).toBeGreaterThan(before);
  });
});
