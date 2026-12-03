import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/app.setup';
import { PrismaService } from '../src/database/prisma.service';
import { WorkshopConfig } from '../src/service-order/infrastructure/workshop/workshop.config';
import {
  dropConnection,
  FakeWorkshopApi,
  respond,
} from './support/fake-workshop-api';

const clienteId = 'd290f1ee-6c54-4b01-90e6-d701748f0851';
const veiculoId = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const vehicle = { veiculoId, placa: 'ABC1D23', marca: 'Fiat', modelo: 'Uno' };

type Body = { osId: string; status: string };

describe('API de ordens de serviço (e2e)', () => {
  const workshop = new FakeWorkshopApi();
  const jwt = new JwtService();
  const sign = (sub: number, roles: string) =>
    jwt.sign(
      { sub, roles },
      { secret: process.env.JWT_ACCESS_SECRET, expiresIn: '5m' },
    );
  const staff = sign(42, 'funcionario');
  const admin = sign(1, 'admin');
  let app: INestApplication<App>;
  let prisma: PrismaService;

  const call = (
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    body?: object,
    token = staff,
  ) =>
    request(app.getHttpServer())
      [method](`/ordens-servico${path}`)
      .set('authorization', `Bearer ${token}`)
      .send(body);
  const open = async () => {
    const res = await call('post', '', { mecanicoId: 7, clienteId, veiculoId });
    expect(res.status).toBe(201);
    return (res.body as Body).osId;
  };
  const advance = (id: string, status: string) =>
    call('patch', `/${id}/status`, { status }).expect(200);
  const cleanDatabase = async () => {
    await prisma.serviceOrderItem.deleteMany();
    await prisma.serviceOrderStatusHistory.deleteMany();
    await prisma.serviceOrder.deleteMany();
  };

  beforeAll(() => workshop.start());
  afterAll(() => workshop.stop());

  beforeEach(async () => {
    workshop.reset();
    workshop.on('/usuarios/7', respond(200, { idUsuario: 7, nome: 'Maria' }));
    workshop.on(
      `/clientes/${clienteId}`,
      respond(200, {
        clienteId,
        nome: 'Ana',
        numDocumento: '11144477735',
        veiculos: [{ ...vehicle, deletadoEm: null }],
      }),
    );
    workshop.on(
      '/servico/1',
      respond(200, { servicoId: 1, descricao: 'Troca de óleo', valor: 80 }),
    );
    workshop.on(
      '/pecas/1',
      respond(200, { pecaId: 1, nome: 'Filtro', qtdEstoque: 5, valorUn: 19.9 }),
    );
    workshop.on(
      '/insumos/1',
      respond(200, { insumoId: 1, nome: 'Óleo', qtdEstoque: 9, valorUn: 30 }),
    );
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(WorkshopConfig)
      .useValue(new WorkshopConfig({ WORKSHOP_API_BASE_URL: workshop.baseUrl }))
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    await cleanDatabase();
  });

  afterEach(async () => {
    await cleanDatabase();
    await app.close();
  });

  it('percorre o fluxo completo da OS', async () => {
    const id = await open();
    await call('post', `/${id}/servicos`, { servicoId: 1, quantidade: 1 });
    await call('post', `/${id}/pecas`, { pecaId: 1, qtd: 2 });
    await call('post', `/${id}/insumos`, { insumoId: 1, qtdConsumida: 4 });
    await advance(id, 'em_diagnostico');
    await advance(id, 'aguardando_aprovacao');
    await call('post', `/${id}/aprovar-orcamento`).expect(201);
    await advance(id, 'finalizada');
    await advance(id, 'entregue');

    const res = await call('get', `/${id}`).expect(200);
    expect(res.body).toMatchObject({
      status: 'entregue',
      valorFinal: 239.8,
      servicosRealizados: [{ descricao: 'Troca de óleo' }],
      pecasUtilizadas: [{ qtd: 2 }],
      insumosConsumidos: [{ qtdConsumida: 4 }],
    });
    const { historicoStatus } = res.body as {
      historicoStatus: { statusNovo: string; usuarioId: number }[];
    };
    expect(
      historicoStatus.map(({ statusNovo, usuarioId }) => [
        statusNovo,
        usuarioId,
      ]),
    ).toEqual([
      ['recebida', 42],
      ['em_diagnostico', 42],
      ['aguardando_aprovacao', 42],
      ['em_execucao', 42],
      ['finalizada', 42],
      ['entregue', 42],
    ]);
    const time = await call('get', '/metricas/tempo-medio').expect(200);
    expect(
      (time.body as { tempoMedioMs: number }).tempoMedioMs,
    ).toBeGreaterThanOrEqual(0);
  });

  it('repassa ao monolito o token recebido', async () => {
    await open();
    expect(workshop.requests.map(({ authorization }) => authorization)).toEqual(
      [`Bearer ${staff}`, `Bearer ${staff}`],
    );
  });

  it('com o monolito fora do ar recusa abrir e continua consultando', async () => {
    const id = await open();
    workshop.reset();
    workshop.otherwise(dropConnection);
    await call('post', '', { mecanicoId: 7, clienteId, veiculoId }).expect(503);
    await call('get', `/${id}`).expect(200);
    await advance(id, 'em_diagnostico');
    await request(app.getHttpServer()).get('/health/ready').expect(200);
    expect(await prisma.serviceOrder.count()).toBe(1);
  });

  it('remover em execução exige administrador', async () => {
    const id = await open();
    await prisma.serviceOrder.update({
      where: { id },
      data: { status: 'IN_EXECUTION' },
    });
    await call('delete', `/${id}`).expect(403);
    await call('delete', `/${id}`, undefined, admin).expect(204);
    await call('get', `/${id}`).expect(404);
    expect(
      await prisma.serviceOrderStatusHistory.count({
        where: { serviceOrderId: id, newStatus: 'CANCELLED', userId: 1 },
      }),
    ).toBe(1);
  });

  it('alterações simultâneas: uma vence e as outras recebem 409 ou 400', async () => {
    const id = await open();
    const responses = await Promise.all(
      Array.from({ length: 6 }, () =>
        call('patch', `/${id}/status`, { status: 'em_diagnostico' }),
      ),
    );
    const statuses = responses.map(({ status }) => status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    expect(statuses.every((status) => [200, 400, 409].includes(status))).toBe(
      true,
    );
  });

  it('consulta pública exige o documento do dono', async () => {
    const id = await open();
    const get = (document: string) =>
      request(app.getHttpServer()).get(
        `/publico/ordens-servico/${id}?numDocumento=${document}`,
      );
    const res = await get('111.444.777-35').expect(200);
    expect(res.body).toMatchObject({
      osId: id,
      historicoStatus: [{ usuarioId: null }],
    });
    await get('00000000000').expect(403);
  });
});
