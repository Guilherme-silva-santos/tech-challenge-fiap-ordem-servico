import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/database/prisma.service';
import { TransactionContext } from '../src/database/transaction-context';
import { Money } from '../src/service-order/domain/money';
import { ServiceOrder } from '../src/service-order/domain/service-order.entity';
import { ServiceOrderConflictException } from '../src/service-order/domain/service-order.exceptions';
import {
  SERVICE_ORDER_STATUSES,
  type ServiceOrderStatus,
} from '../src/service-order/domain/service-order-status';
import { PrismaServiceOrderRepository } from '../src/service-order/infrastructure/persistence/prisma-service-order.repository';
import {
  buildItem,
  customer,
  mechanic,
  vehicle,
} from './support/service-order-fakes';

describe('PrismaServiceOrderRepository (e2e)', () => {
  const prisma = new PrismaService();
  const repository = new PrismaServiceOrderRepository(
    new TransactionContext(prisma),
  );

  const open = (
    overrides: Partial<Parameters<typeof ServiceOrder.open>[0]> = {},
  ) =>
    ServiceOrder.open({
      id: randomUUID(),
      mechanic,
      customer,
      vehicle,
      openedBy: 42,
      ...overrides,
    });
  const saved = async (overrides = {}) => {
    const order = open(overrides);
    await repository.save(order);
    return order;
  };
  const load = async (id: string) => {
    const order = await repository.findById(id);
    if (!order) throw new Error('OS não encontrada');
    return order;
  };
  const cleanDatabase = async () => {
    await prisma.serviceOrderItem.deleteMany();
    await prisma.serviceOrderStatusHistory.deleteMany();
    await prisma.serviceOrder.deleteMany();
  };

  beforeAll(async () => {
    await prisma.onModuleInit();
    await cleanDatabase();
  });
  afterEach(cleanDatabase);
  afterAll(() => prisma.onModuleDestroy());

  it('grava e recupera a OS completa', async () => {
    const order = open();
    order.setItem(buildItem({ type: 'SUPPLY' }));
    order.setItem(buildItem({ type: 'PART', catalogItemId: 2 }));
    order.setItem(buildItem({ type: 'PART', catalogItemId: 1 }));
    order.setItem(buildItem({ type: 'SERVICE', quantity: 1 }));
    await repository.save(order);

    const restored = await load(order.id);
    expect(restored).toMatchObject({
      id: order.id,
      mechanic,
      customer,
      vehicle,
      status: 'RECEIVED',
      version: 1,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      deletedAt: null,
    });
    expect(
      restored.items.map((item) => [item.type, item.catalogItemId]),
    ).toEqual([
      ['SERVICE', 1],
      ['PART', 1],
      ['PART', 2],
      ['SUPPLY', 1],
    ]);
    expect(restored.items[1]).toEqual(buildItem());
    expect(restored.total().cents).toBe(order.total().cents);
    const row = await prisma.serviceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row.totalAmount.toFixed(2)).toBe(order.total().toString());
  });

  it('preserva o maior valor permitido', async () => {
    const order = open();
    order.setItem(
      buildItem({ quantity: 100, unitPrice: Money.fromCents(9_999_999_999) }),
    );
    await repository.save(order);
    expect((await load(order.id)).total().cents).toBe(999_999_999_900);
  });

  it('atualiza, troca e remove itens', async () => {
    const order = await saved();
    order.setItem(buildItem({ catalogItemId: 1 }));
    order.setItem(buildItem({ catalogItemId: 2 }));
    await repository.save(order);

    const loaded = await load(order.id);
    loaded.setItem(buildItem({ catalogItemId: 1, quantity: 9 }));
    loaded.removeItem('PART', 2);
    await repository.save(loaded);

    const { items, version } = await load(order.id);
    expect(items).toEqual([buildItem({ catalogItemId: 1, quantity: 9 })]);
    expect(version).toBe(3);
  });

  it('mexe apenas na OS salva', async () => {
    const other = await saved();
    other.setItem(buildItem());
    await repository.save(other);
    const order = await saved();
    order.advanceTo('IN_DIAGNOSIS');
    await repository.save(order);

    const untouched = await load(other.id);
    expect(untouched).toMatchObject({ status: 'RECEIVED', version: 2 });
    expect(untouched.items).toHaveLength(1);
  });

  it('salva várias vezes a mesma instância sem repetir o histórico', async () => {
    const order = await saved();
    order.advanceTo('IN_DIAGNOSIS', { userId: 7, reason: 'triagem' });
    await repository.save(order);
    await repository.save(order);
    expect(await repository.findStatusHistory(order.id)).toMatchObject([
      { previousStatus: null, newStatus: 'RECEIVED', userId: 42, reason: null },
      {
        previousStatus: 'RECEIVED',
        newStatus: 'IN_DIAGNOSIS',
        userId: 7,
        reason: 'triagem',
        occurredAt: order.updatedAt,
      },
    ]);
  });

  it('mantém a ordem das transições gravadas juntas', async () => {
    const order = open();
    order.setItem(buildItem());
    order.advanceTo('IN_DIAGNOSIS');
    order.advanceTo('AWAITING_APPROVAL');
    order.approveQuote();
    await repository.save(order);
    const history = await repository.findStatusHistory(order.id);
    expect(history.map(({ newStatus }) => newStatus)).toEqual([
      'RECEIVED',
      'IN_DIAGNOSIS',
      'AWAITING_APPROVAL',
      'IN_EXECUTION',
    ]);
  });

  describe('concorrência', () => {
    it('recusa versão antiga sem gravar nada', async () => {
      const { id } = await saved();
      const first = await load(id);
      const second = await load(id);
      first.advanceTo('IN_DIAGNOSIS');
      await repository.save(first);

      second.setItem(buildItem());
      second.cancel();
      await expect(repository.save(second)).rejects.toThrow(
        ServiceOrderConflictException,
      );
      expect(second.version).toBe(1);
      expect(second.pendingTransitions).toHaveLength(1);
      expect(await load(id)).toMatchObject({
        status: 'IN_DIAGNOSIS',
        version: 2,
        items: [],
      });
      expect(await repository.findStatusHistory(id)).toHaveLength(2);
    });

    it('aceita só uma entre várias gravações simultâneas', async () => {
      const { id } = await saved();
      const copies = await Promise.all(
        Array.from({ length: 8 }, () => load(id)),
      );
      const results = await Promise.allSettled(
        copies.map((copy, index) => {
          copy.setItem(buildItem({ catalogItemId: index + 1 }));
          return repository.save(copy);
        }),
      );
      const rejected = results.filter((result) => result.status === 'rejected');
      expect(rejected).toHaveLength(7);
      rejected.forEach(({ reason }) =>
        expect(reason).toBeInstanceOf(ServiceOrderConflictException),
      );
      const stored = await load(id);
      expect(stored.items).toHaveLength(1);
      expect(stored.version).toBe(2);
    });

    it('recusa criar uma OS com id já usado', async () => {
      const { id } = await saved();
      await expect(repository.save(open({ id }))).rejects.toThrow(
        ServiceOrderConflictException,
      );
      expect(await repository.findStatusHistory(id)).toHaveLength(1);
    });

    it('recusa alterar uma OS removida por outra operação', async () => {
      const { id } = await saved();
      const stale = await load(id);
      await prisma.serviceOrder.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      stale.setItem(buildItem());
      await expect(repository.save(stale)).rejects.toThrow(
        ServiceOrderConflictException,
      );
    });

    it('desfaz OS e itens quando o histórico falha', async () => {
      const order = open({ openedBy: 3_000_000_000 });
      order.setItem(buildItem());
      await expect(repository.save(order)).rejects.toThrow();
      expect(order.isNew).toBe(true);
      expect(await prisma.serviceOrder.count()).toBe(0);
      expect(await prisma.serviceOrderItem.count()).toBe(0);
    });
  });

  describe('consultas', () => {
    it.each(['', 'order-1', "' OR 1=1 --", randomUUID()])(
      'não encontra a OS "%s"',
      async (id) => {
        await saved();
        expect(await repository.findById(id)).toBeNull();
        expect(await repository.findStatusHistory(id)).toEqual([]);
      },
    );

    it('esconde a OS removida e mantém o histórico', async () => {
      const order = await saved();
      order.remove();
      await repository.save(order);
      expect(await repository.findById(order.id)).toBeNull();
      expect(
        await repository.findMany({ statuses: SERVICE_ORDER_STATUSES }),
      ).toEqual([]);
      expect(await repository.findStatusHistory(order.id)).toHaveLength(2);
    });

    it('filtra por status e cliente', async () => {
      const order = await saved();
      const other = await saved({
        customer: { ...customer, id: 'customer-2' },
      });
      other.advanceTo('IN_DIAGNOSIS');
      await repository.save(other);
      const find = async (
        statuses: readonly ServiceOrderStatus[],
        customerId?: string,
      ) =>
        (await repository.findMany({ statuses, customerId })).map(
          ({ id }) => id,
        );

      expect(await find(SERVICE_ORDER_STATUSES)).toEqual(
        expect.arrayContaining([order.id, other.id]),
      );
      expect(await find(['IN_DIAGNOSIS'])).toEqual([other.id]);
      expect(await find(SERVICE_ORDER_STATUSES, customer.id)).toEqual([
        order.id,
      ]);
      expect(await find(['IN_DIAGNOSIS'], customer.id)).toEqual([]);
      expect(await find([])).toEqual([]);
    });

    it.each(SERVICE_ORDER_STATUSES)('recupera o status %s', async (status) => {
      const { id } = await saved();
      await prisma.serviceOrder.update({ where: { id }, data: { status } });
      expect((await load(id)).status).toBe(status);
    });
  });

  describe('tempo médio de execução', () => {
    const at = (seconds: number) =>
      new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));
    const track = async (
      entries: [ServiceOrderStatus, number][],
      deletedAt: Date | null = null,
    ) => {
      const { id } = await saved();
      await prisma.serviceOrder.update({ where: { id }, data: { deletedAt } });
      await prisma.serviceOrderStatusHistory.createMany({
        data: entries.map(([newStatus, seconds]) => ({
          serviceOrderId: id,
          newStatus,
          createdAt: at(seconds),
        })),
      });
    };

    it('é zero sem execuções concluídas', async () => {
      await track([['IN_EXECUTION', 0]]);
      expect(await repository.averageExecutionTimeMs()).toBe(0);
    });

    it('considera o primeiro início e o primeiro fim das OS não removidas', async () => {
      await track([
        ['IN_EXECUTION', 0],
        ['IN_EXECUTION', 5],
        ['FINISHED', 10],
        ['FINISHED', 50],
      ]);
      await track([
        ['IN_EXECUTION', 0],
        ['FINISHED', 21],
      ]);
      await track([['IN_EXECUTION', 0]]);
      await track(
        [
          ['IN_EXECUTION', 0],
          ['FINISHED', 900],
        ],
        new Date(),
      );
      expect(await repository.averageExecutionTimeMs()).toBe(15_500);
    });
  });
});
