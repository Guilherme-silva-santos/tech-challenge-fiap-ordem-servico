import {
  buildItem,
  buildOrder,
  customer,
  FakeCatalogGateway,
  FakeRegistryGateway,
  FakeServiceOrderRepository,
  sagaDeps,
  vehicle,
} from '../../../../test/support/service-order-fakes';
import { Money } from '../../domain/money';
import type { ServiceOrder } from '../../domain/service-order.entity';
import {
  CancellationForbiddenException,
  CatalogItemNotFoundException,
  CustomerNotFoundException,
  DocumentMismatchException,
  InsufficientStockException,
  InvalidQuantityException,
  ItemsLockedException,
  MechanicNotFoundException,
  ServiceOrderConflictException,
  ServiceOrderNotFoundException,
  VehicleNotFoundException,
  VehicleOwnershipException,
} from '../../domain/service-order.exceptions';
import { AdvanceServiceOrderStatusUseCase } from './advance-service-order-status.use-case';
import { ApproveQuoteUseCase } from './approve-quote.use-case';
import { CancelServiceOrderUseCase } from './cancel-service-order.use-case';
import { GetAverageExecutionTimeUseCase } from './get-average-execution-time.use-case';
import { GetPublicServiceOrderUseCase } from './get-public-service-order.use-case';
import { GetServiceOrderUseCase } from './get-service-order.use-case';
import { GetStatusHistoryUseCase } from './get-status-history.use-case';
import { ListServiceOrdersUseCase } from './list-service-orders.use-case';
import { OpenServiceOrderUseCase } from './open-service-order.use-case';
import { RejectQuoteUseCase } from './reject-quote.use-case';
import { RemoveServiceOrderItemUseCase } from './remove-service-order-item.use-case';
import { RemoveServiceOrderUseCase } from './remove-service-order.use-case';
import { SetServiceOrderItemUseCase } from './set-service-order-item.use-case';

const setup = (...orders: ServiceOrder[]) =>
  new FakeServiceOrderRepository(...orders);

describe('OpenServiceOrderUseCase', () => {
  const input = {
    mechanicId: 7,
    customerId: customer.id,
    vehicleId: vehicle.id,
  };

  it('abre a OS com snapshot do cadastro', async () => {
    const orders = setup();
    const useCase = new OpenServiceOrderUseCase(
      orders,
      new FakeRegistryGateway(),
      ...sagaDeps(),
    );
    const { id } = await useCase.execute({ ...input, userId: 42 });
    const stored = orders.stored.get(id);
    expect(stored).toMatchObject({ status: 'RECEIVED', customer, vehicle });
    expect(stored?.customer).not.toHaveProperty('vehicles');
    expect(orders.history.get(id)).toMatchObject([
      { newStatus: 'RECEIVED', userId: 42 },
    ]);
  });

  it('usa o mecânico no histórico quando não há usuário', async () => {
    const orders = setup();
    const { id } = await new OpenServiceOrderUseCase(
      orders,
      new FakeRegistryGateway(),
      ...sagaDeps(),
    ).execute(input);
    expect(orders.history.get(id)?.[0].userId).toBe(7);
  });

  it.each<
    [string, (r: FakeRegistryGateway) => void, new (...a: never[]) => Error]
  >([
    [
      'mecânico inexistente',
      (r) => (r.mechanic = null),
      MechanicNotFoundException,
    ],
    [
      'cliente inexistente',
      (r) => (r.customer = null),
      CustomerNotFoundException,
    ],
    [
      'veículo de outro cliente',
      (r) => (r.customer = { ...customer, vehicles: [] }),
      VehicleOwnershipException,
    ],
    [
      'veículo inexistente',
      (r) => {
        r.customer = { ...customer, vehicles: [] };
        r.existingVehicles = [];
      },
      VehicleNotFoundException,
    ],
  ])('não grava com %s', async (_, arrange, expected) => {
    const orders = setup();
    const registry = new FakeRegistryGateway();
    arrange(registry);
    await expect(
      new OpenServiceOrderUseCase(orders, registry, ...sagaDeps()).execute(
        input,
      ),
    ).rejects.toBeInstanceOf(expected);
    expect(orders.stored.size).toBe(0);
  });
});

describe('SetServiceOrderItemUseCase', () => {
  const input = {
    orderId: 'order-1',
    type: 'PART' as const,
    catalogItemId: 1,
    quantity: 2,
  };

  it('grava o item com nome e preço do catálogo', async () => {
    const orders = setup(buildOrder());
    const catalog = new FakeCatalogGateway();
    await new SetServiceOrderItemUseCase(orders, catalog).execute(input);
    expect(catalog.calls).toEqual([['PART', 1]]);
    expect(orders.stored.get('order-1')?.items).toEqual([buildItem()]);
  });

  it('atualiza preço e quantidade de item existente', async () => {
    const orders = setup(buildOrder('RECEIVED', { items: [buildItem()] }));
    const catalog = new FakeCatalogGateway();
    catalog.item = { ...catalog.item!, unitPrice: Money.fromDecimal('30') };
    const order = await new SetServiceOrderItemUseCase(orders, catalog).execute(
      { ...input, quantity: 5 },
    );
    expect(order.total().toString()).toBe('150.00');
  });

  it('compara o total pedido com o estoque, não só o acréscimo', async () => {
    const orders = setup(
      buildOrder('RECEIVED', { items: [buildItem({ quantity: 5 })] }),
    );
    await expect(
      new SetServiceOrderItemUseCase(orders, new FakeCatalogGateway()).execute({
        ...input,
        quantity: 6,
      }),
    ).rejects.toBeInstanceOf(InsufficientStockException);
    expect(orders.stored.get('order-1')?.items[0].quantity).toBe(5);
  });

  it('serviço não tem controle de estoque', async () => {
    const orders = setup(buildOrder());
    const catalog = new FakeCatalogGateway();
    catalog.item = { ...catalog.item!, availableStock: null };
    const order = await new SetServiceOrderItemUseCase(orders, catalog).execute(
      { ...input, type: 'SERVICE', quantity: 100 },
    );
    expect(order.itemsOfType('SERVICE')[0].quantity).toBe(100);
  });

  it('falha quando o item não existe no catálogo', async () => {
    const catalog = new FakeCatalogGateway();
    catalog.item = null;
    await expect(
      new SetServiceOrderItemUseCase(setup(buildOrder()), catalog).execute(
        input,
      ),
    ).rejects.toBeInstanceOf(CatalogItemNotFoundException);
  });

  it('rejeita quantidade inválida', async () => {
    await expect(
      new SetServiceOrderItemUseCase(
        setup(buildOrder()),
        new FakeCatalogGateway(),
      ).execute({ ...input, quantity: 0 }),
    ).rejects.toBeInstanceOf(InvalidQuantityException);
  });

  it('não consulta o catálogo com itens travados', async () => {
    const catalog = new FakeCatalogGateway();
    await expect(
      new SetServiceOrderItemUseCase(
        setup(buildOrder('AWAITING_APPROVAL')),
        catalog,
      ).execute(input),
    ).rejects.toBeInstanceOf(ItemsLockedException);
    expect(catalog.calls).toEqual([]);
  });

  it('não sobrescreve alteração concorrente', async () => {
    const orders = setup(
      buildOrder('IN_DIAGNOSIS', { items: [buildItem({ quantity: 1 })] }),
    );
    const catalog = new FakeCatalogGateway();
    const item = catalog.item;
    jest.spyOn(catalog, 'findItem').mockImplementation(async () => {
      await new AdvanceServiceOrderStatusUseCase(orders, ...sagaDeps()).execute(
        {
          orderId: 'order-1',
          status: 'AWAITING_APPROVAL',
        },
      );
      return item;
    });
    await expect(
      new SetServiceOrderItemUseCase(orders, catalog).execute(input),
    ).rejects.toBeInstanceOf(ServiceOrderConflictException);
    expect(orders.stored.get('order-1')).toMatchObject({
      status: 'AWAITING_APPROVAL',
      items: [buildItem({ quantity: 1 })],
    });
  });
});

const staff = { kind: 'USER', userId: 5, isAdmin: false } as const;
const admin = { kind: 'USER', userId: 1, isAdmin: true } as const;
const system = { kind: 'SYSTEM' } as const;

describe.each([CancelServiceOrderUseCase, RemoveServiceOrderUseCase])(
  'permissão em %p',
  (UseCase) => {
    it('usuário comum não cancela OS em execução', async () => {
      const orders = setup(buildOrder('IN_EXECUTION'));
      await expect(
        new UseCase(orders, ...sagaDeps()).execute({
          orderId: 'order-1',
          actor: staff,
        }),
      ).rejects.toBeInstanceOf(CancellationForbiddenException);
      expect(orders.stored.get('order-1')).toMatchObject({
        status: 'IN_EXECUTION',
        deletedAt: null,
      });
    });

    it.each([
      ['IN_EXECUTION', admin, 1],
      ['IN_EXECUTION', system, null],
      ['RECEIVED', staff, 5],
      ['IN_DIAGNOSIS', staff, 5],
      ['AWAITING_APPROVAL', staff, 5],
    ] as const)('cancela %s com %j', async (status, actor, userId) => {
      const orders = setup(buildOrder(status));
      await new UseCase(orders, ...sagaDeps()).execute({
        orderId: 'order-1',
        actor,
        reason: 'motivo',
      });
      expect(orders.stored.get('order-1')?.status).toBe('CANCELLED');
      expect(orders.history.get('order-1')).toMatchObject([
        { newStatus: 'CANCELLED', userId, reason: 'motivo' },
      ]);
    });
  },
);

describe('mudanças de estado', () => {
  it('remove item', async () => {
    const orders = setup(buildOrder('RECEIVED', { items: [buildItem()] }));
    await new RemoveServiceOrderItemUseCase(orders).execute({
      orderId: 'order-1',
      type: 'PART',
      catalogItemId: 1,
    });
    expect(orders.stored.get('order-1')?.items).toEqual([]);
  });

  it('avança o status', async () => {
    const orders = setup(buildOrder());
    await new AdvanceServiceOrderStatusUseCase(orders, ...sagaDeps()).execute({
      orderId: 'order-1',
      status: 'IN_DIAGNOSIS',
      userId: 5,
    });
    expect(orders.history.get('order-1')).toMatchObject([
      { previousStatus: 'RECEIVED', newStatus: 'IN_DIAGNOSIS', userId: 5 },
    ]);
  });

  it.each([
    [
      'aprovação',
      (orders: FakeServiceOrderRepository) =>
        new ApproveQuoteUseCase(orders, ...sagaDeps()),
      'IN_EXECUTION',
    ],
    [
      'rejeição',
      (orders: FakeServiceOrderRepository) => new RejectQuoteUseCase(orders),
      'REJECTED',
    ],
  ] as const)('%s grava o novo status', async (_, build, status) => {
    const orders = setup(buildOrder('AWAITING_APPROVAL'));
    await build(orders).execute({
      orderId: 'order-1',
      userId: 5,
      reason: 'motivo',
    });
    expect(orders.stored.get('order-1')?.status).toBe(status);
    expect(orders.history.get('order-1')).toMatchObject([
      { newStatus: status, userId: 5, reason: 'motivo' },
    ]);
  });

  it('remove a OS cancelando e deixando de encontrá-la', async () => {
    const orders = setup(buildOrder());
    await new RemoveServiceOrderUseCase(orders, ...sagaDeps()).execute({
      orderId: 'order-1',
      actor: staff,
    });
    expect(orders.stored.get('order-1')?.status).toBe('CANCELLED');
    await expect(
      new GetServiceOrderUseCase(orders).execute('order-1'),
    ).rejects.toBeInstanceOf(ServiceOrderNotFoundException);
  });
});

describe('consultas', () => {
  it('busca por id', async () => {
    const order = await new GetServiceOrderUseCase(setup(buildOrder())).execute(
      'order-1',
    );
    expect(order.id).toBe('order-1');
  });

  it('consulta pública exige o documento do dono', async () => {
    const useCase = new GetPublicServiceOrderUseCase(setup(buildOrder()));
    const order = await useCase.execute({
      orderId: 'order-1',
      document: '11144477735',
    });
    expect(order.id).toBe('order-1');
    await expect(
      useCase.execute({ orderId: 'order-1', document: '000' }),
    ).rejects.toBeInstanceOf(DocumentMismatchException);
  });

  it('devolve o histórico só de OS existente', async () => {
    const orders = setup(buildOrder());
    await new AdvanceServiceOrderStatusUseCase(orders, ...sagaDeps()).execute({
      orderId: 'order-1',
      status: 'IN_DIAGNOSIS',
    });
    const useCase = new GetStatusHistoryUseCase(orders);
    expect(await useCase.execute('order-1')).toHaveLength(1);
    await expect(useCase.execute('missing')).rejects.toBeInstanceOf(
      ServiceOrderNotFoundException,
    );
  });

  describe('listagem', () => {
    const orders = setup(
      buildOrder('RECEIVED', { id: 'received' }),
      buildOrder('FINISHED', { id: 'finished' }),
      buildOrder('DELIVERED', { id: 'delivered' }),
      buildOrder('CANCELLED', { id: 'cancelled' }),
      buildOrder('IN_EXECUTION', {
        id: 'other',
        customer: { ...customer, id: 'customer-2' },
      }),
      buildOrder('IN_EXECUTION', { id: 'deleted', deletedAt: new Date() }),
    );
    const useCase = new ListServiceOrdersUseCase(orders);
    const ids = async (...args: Parameters<typeof useCase.execute>) =>
      (await useCase.execute(...args)).map(({ id }) => id);

    it('oculta finalizadas, entregues e removidas', async () => {
      expect(await ids()).toEqual(['other', 'received', 'cancelled']);
    });

    it('mostra finalizadas com filtro explícito', async () => {
      expect(await ids({ status: 'FINISHED' })).toEqual(['finished']);
    });

    it('filtra por cliente', async () => {
      expect(await ids({ customerId: 'customer-2' })).toEqual(['other']);
    });
  });

  it('converte o tempo médio', async () => {
    const orders = setup();
    orders.averageMs = 5_400_000;
    expect(await new GetAverageExecutionTimeUseCase(orders).execute()).toEqual({
      milliseconds: 5_400_000,
      minutes: 90,
      hours: 1.5,
    });
  });
});
