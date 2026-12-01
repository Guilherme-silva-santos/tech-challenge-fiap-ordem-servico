import { Test, type TestingModule } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { AdvanceServiceOrderStatusUseCase } from '../src/service-order/application/use-cases/advance-service-order-status.use-case';
import { ApproveQuoteUseCase } from '../src/service-order/application/use-cases/approve-quote.use-case';
import { CancelServiceOrderUseCase } from '../src/service-order/application/use-cases/cancel-service-order.use-case';
import { GetAverageExecutionTimeUseCase } from '../src/service-order/application/use-cases/get-average-execution-time.use-case';
import { GetPublicServiceOrderUseCase } from '../src/service-order/application/use-cases/get-public-service-order.use-case';
import { GetServiceOrderUseCase } from '../src/service-order/application/use-cases/get-service-order.use-case';
import { GetStatusHistoryUseCase } from '../src/service-order/application/use-cases/get-status-history.use-case';
import { ListServiceOrdersUseCase } from '../src/service-order/application/use-cases/list-service-orders.use-case';
import { OpenServiceOrderUseCase } from '../src/service-order/application/use-cases/open-service-order.use-case';
import { RejectQuoteUseCase } from '../src/service-order/application/use-cases/reject-quote.use-case';
import { RemoveServiceOrderItemUseCase } from '../src/service-order/application/use-cases/remove-service-order-item.use-case';
import { RemoveServiceOrderUseCase } from '../src/service-order/application/use-cases/remove-service-order.use-case';
import { SetServiceOrderItemUseCase } from '../src/service-order/application/use-cases/set-service-order-item.use-case';
import { AccessTokenContext } from '../src/service-order/infrastructure/workshop/access-token.context';
import { WorkshopConfig } from '../src/service-order/infrastructure/workshop/workshop.config';
import {
  FakeWorkshopApi,
  dropConnection,
  respond,
} from './support/fake-workshop-api';

const USE_CASES = [
  AdvanceServiceOrderStatusUseCase,
  ApproveQuoteUseCase,
  CancelServiceOrderUseCase,
  GetAverageExecutionTimeUseCase,
  GetPublicServiceOrderUseCase,
  GetServiceOrderUseCase,
  GetStatusHistoryUseCase,
  ListServiceOrdersUseCase,
  OpenServiceOrderUseCase,
  RejectQuoteUseCase,
  RemoveServiceOrderItemUseCase,
  RemoveServiceOrderUseCase,
  SetServiceOrderItemUseCase,
];

const input = {
  mechanicId: 7,
  customerId: 'customer-1',
  vehicleId: 'vehicle-1',
  userId: 42,
};

describe('ServiceOrderModule (e2e)', () => {
  const api = new FakeWorkshopApi();
  let moduleRef: TestingModule;
  let prisma: PrismaService;

  const asUser = <T>(callback: () => T) =>
    moduleRef.get(AccessTokenContext).run('user-token', callback);
  const open = () =>
    asUser(() => moduleRef.get(OpenServiceOrderUseCase).execute(input));
  const cleanDatabase = async () => {
    await prisma.serviceOrderItem.deleteMany();
    await prisma.serviceOrderStatusHistory.deleteMany();
    await prisma.serviceOrder.deleteMany();
  };

  beforeAll(() => api.start());
  afterAll(() => api.stop());

  beforeEach(async () => {
    api.reset();
    api.on('/usuarios/7', respond(200, { idUsuario: 7, nome: 'Maria' }));
    api.on(
      '/clientes/customer-1',
      respond(200, {
        clienteId: 'customer-1',
        nome: 'Ana',
        numDocumento: '11144477735',
        veiculos: [
          {
            veiculoId: 'vehicle-1',
            placa: 'ABC1D23',
            marca: 'Fiat',
            modelo: 'Uno',
            deletadoEm: null,
          },
        ],
      }),
    );
    api.on(
      '/pecas/1',
      respond(200, { pecaId: 1, nome: 'Filtro', qtdEstoque: 5, valorUn: 19.9 }),
    );
    moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(WorkshopConfig)
      .useValue(new WorkshopConfig({ WORKSHOP_API_BASE_URL: api.baseUrl }))
      .compile();
    moduleRef.useLogger(false);
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    await cleanDatabase();
  });

  afterEach(async () => {
    await cleanDatabase();
    await moduleRef.close();
  });

  it('registra todos os casos de uso', () => {
    USE_CASES.forEach((useCase) =>
      expect(moduleRef.get<object>(useCase)).toBeInstanceOf(useCase),
    );
  });

  it('abre a OS e inclui item com o snapshot do monolito', async () => {
    const { id } = await open();
    await asUser(() =>
      moduleRef.get(SetServiceOrderItemUseCase).execute({
        orderId: id,
        type: 'PART',
        catalogItemId: 1,
        quantity: 2,
      }),
    );
    api.otherwise(dropConnection);
    const order = await moduleRef.get(GetServiceOrderUseCase).execute(id);
    expect(order).toMatchObject({
      status: 'RECEIVED',
      version: 2,
      mechanic: { name: 'Maria' },
      customer: { name: 'Ana' },
      vehicle: { plate: 'ABC1D23' },
    });
    expect(order.total().toString()).toBe('39.80');
  });

  it('não grava nada com o monolito fora do ar', async () => {
    api.on('/clientes/customer-1', dropConnection);
    await expect(open()).rejects.toMatchObject({ kind: 'UNAVAILABLE' });
    expect(await prisma.serviceOrder.count()).toBe(0);
  });

  it('cancela e consulta OS existente sem depender do monolito', async () => {
    const { id } = await open();
    api.reset();
    api.otherwise(dropConnection);
    const actor = { kind: 'USER', userId: 42, isAdmin: false } as const;
    await moduleRef
      .get(CancelServiceOrderUseCase)
      .execute({ orderId: id, actor });
    expect(
      await moduleRef.get(GetStatusHistoryUseCase).execute(id),
    ).toHaveLength(2);
    expect(api.requests).toHaveLength(0);
  });
});
