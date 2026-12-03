import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { JwtService, type JwtSignOptions } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  buildItem,
  buildOrder,
  customer,
  FakeCatalogGateway,
  FakeRegistryGateway,
  FakeServiceOrderRepository,
  ImmediateUnitOfWork,
  mechanic,
  vehicle,
} from '../../../../test/support/service-order-fakes';
import { setupApp } from '../../../app.setup';
import { AuthConfig } from '../../../auth/auth.config';
import { AuthModule } from '../../../auth/auth.module';
import { DomainExceptionFilter } from '../../../shared/http/domain-exception.filter';
import {
  UpstreamForbiddenException,
  UpstreamUnauthorizedException,
  UpstreamUnavailableException,
} from '../../application/ports/gateway.exceptions';
import { CatalogGateway } from '../../application/ports/catalog.gateway';
import { UnitOfWork } from '../../application/ports/unit-of-work';
import { SagaStateRepository } from '../../application/saga/saga-state.repository';
import { MessagingModule } from '../../../messaging/messaging.module';
import { RegistryGateway } from '../../application/ports/registry.gateway';
import { Money } from '../../domain/money';
import { ServiceOrderRepository } from '../../domain/service-order.repository';
import { ServiceOrderConflictException } from '../../domain/service-order.exceptions';
import {
  PUBLIC_STATUS,
  SERVICE_ORDER_STATUSES,
  type ServiceOrderStatus,
} from '../../domain/service-order-status';
import { ServiceOrderModule } from '../../service-order.module';
import { AccessTokenContext } from '../workshop/access-token.context';
import { WorkshopConfig } from '../workshop/workshop.config';

const SECRET = 'fictional-test-secret';
const ID = randomUUID();
const CUSTOMER_ID = randomUUID();
const VEHICLE_ID = randomUUID();
const BASE = '/ordens-servico';
const UNKNOWN = `${BASE}/${randomUUID()}`;
const jwt = new JwtService();

const sign = (
  payload: object = { sub: 42, email: 'u@workshop.test', roles: 'funcionario' },
  options: JwtSignOptions = {},
) => jwt.sign(payload, { secret: SECRET, expiresIn: '5m', ...options });

const staff = sign();
const admin = sign({ sub: 1, roles: 'admin' });

describe('API de ordens de serviço', () => {
  let app: INestApplication<App>;
  let orders: FakeServiceOrderRepository;
  let registry: FakeRegistryGateway;
  let catalog: FakeCatalogGateway;

  const seed = (
    status: ServiceOrderStatus = 'RECEIVED',
    overrides: Parameters<typeof buildOrder>[1] = {},
  ) => {
    const order = buildOrder(status, { id: ID, ...overrides });
    orders.stored.set(order.id, order);
    return order;
  };
  const call = (
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    body?: object,
    token = staff,
  ) =>
    request(app.getHttpServer())
      [method](path)
      .set('authorization', `Bearer ${token}`)
      .send(body);
  const openBody = {
    mecanicoId: 7,
    clienteId: CUSTOMER_ID,
    veiculoId: VEHICLE_ID,
  };

  beforeEach(async () => {
    orders = new FakeServiceOrderRepository();
    registry = new FakeRegistryGateway();
    registry.customer = {
      ...customer,
      id: CUSTOMER_ID,
      vehicles: [{ ...vehicle, id: VEHICLE_ID }],
    };
    catalog = new FakeCatalogGateway();
    const moduleRef = await Test.createTestingModule({
      imports: [AuthModule, MessagingModule.forRoot(), ServiceOrderModule],
      providers: [{ provide: APP_FILTER, useClass: DomainExceptionFilter }],
    })
      .overrideProvider(AuthConfig)
      .useValue(new AuthConfig({ JWT_ACCESS_SECRET: SECRET }))
      .overrideProvider(WorkshopConfig)
      .useValue(
        new WorkshopConfig({
          WORKSHOP_API_BASE_URL: 'http://workshop.invalid',
        }),
      )
      .overrideProvider(UnitOfWork)
      .useValue(new ImmediateUnitOfWork())
      .overrideProvider(SagaStateRepository)
      .useValue({})
      .overrideProvider(ServiceOrderRepository)
      .useValue(orders)
      .overrideProvider(RegistryGateway)
      .useValue(registry)
      .overrideProvider(CatalogGateway)
      .useValue(catalog)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    setupApp(app, { CORS_ORIGIN: 'http://front.test' });
    await app.init();
  });

  afterEach(() => app.close());

  describe('autenticação', () => {
    const routes = [
      ['post', BASE],
      ['get', BASE],
      ['get', `${BASE}/metricas/tempo-medio`],
      ['get', `${BASE}/${ID}`],
      ['delete', `${BASE}/${ID}`],
      ['patch', `${BASE}/${ID}/status`],
      ['post', `${BASE}/${ID}/aprovar-orcamento`],
      ['post', `${BASE}/${ID}/servicos`],
      ['delete', `${BASE}/${ID}/servicos/1`],
      ['post', `${BASE}/${ID}/pecas`],
      ['delete', `${BASE}/${ID}/pecas/1`],
      ['post', `${BASE}/${ID}/insumos`],
      ['delete', `${BASE}/${ID}/insumos/1`],
    ] as const;

    it.each(routes)('%s %s exige token', async (method, path) => {
      const res = await request(app.getHttpServer())[method](path).expect(401);
      expect(res.body).toEqual({
        statusCode: 401,
        error: 'Unauthorized',
        message: 'Token de acesso não informado',
      });
    });

    const unsigned = (header: object) =>
      [header, { sub: 1, roles: 'admin' }]
        .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
        .join('.') + '.';

    it.each([
      ['texto qualquer', 'abc'],
      ['vazio', ''],
      ['outro segredo', sign({ sub: 1, roles: 'admin' }, { secret: 'other' })],
      ['expirado', sign({ sub: 1, roles: 'admin' }, { expiresIn: '-1s' })],
      [
        'ainda não válido',
        sign({ sub: 1, roles: 'admin' }, { notBefore: '1h' }),
      ],
      ['sem assinatura', unsigned({ alg: 'none', typ: 'JWT' })],
      ['HS512', sign({ sub: 1, roles: 'admin' }, { algorithm: 'HS512' })],
      ['sem sub', sign({ roles: 'admin' })],
      ['sub textual', sign({ sub: '1', roles: 'admin' })],
      ['sub zero', sign({ sub: 0, roles: 'admin' })],
      ['sub fracionado', sign({ sub: 1.5, roles: 'admin' })],
      ['sub acima do limite', sign({ sub: 2_147_483_648, roles: 'admin' })],
      ['sem papel', sign({ sub: 1 })],
      ['papel desconhecido', sign({ sub: 1, roles: 'root' })],
      ['papel em lista', sign({ sub: 1, roles: ['admin'] })],
    ])('recusa token %s', async (_, token) => {
      const res = await request(app.getHttpServer())
        .get(BASE)
        .set('authorization', `Bearer ${token}`)
        .expect(401);
      expect((res.body as { message: string }).message).toMatch(
        /^Token de acesso (inválido|não informado)/,
      );
    });

    it('recusa outro esquema de autenticação', () =>
      request(app.getHttpServer())
        .get(BASE)
        .set('authorization', `Basic ${staff}`)
        .expect(401));

    it.each(['admin', 'funcionario', 'mecanico'])('aceita %s', (roles) =>
      call('get', BASE, undefined, sign({ sub: 1, roles })).expect(200),
    );
  });

  describe('abertura', () => {
    it('abre a OS e responde no formato do front', async () => {
      const res = await call('post', BASE, openBody).expect(201);
      const body = res.body as { osId: string };
      expect(body).toEqual({
        osId: expect.any(String) as string,
        usuarioId: 7,
        clienteId: CUSTOMER_ID,
        veiculoId: VEHICLE_ID,
        status: 'recebida',
        valorFinal: 0,
        criadoEm: expect.any(String) as string,
        atualizadoEm: expect.any(String) as string,
        deletadoEm: null,
        mecanico: { idUsuario: 7, nome: mechanic.name },
        cliente: {
          clienteId: CUSTOMER_ID,
          nome: customer.name,
          numDocumento: customer.document,
        },
        veiculo: {
          veiculoId: VEHICLE_ID,
          placa: vehicle.plate,
          marca: vehicle.brand,
          modelo: vehicle.model,
        },
        servicosRealizados: [],
        pecasUtilizadas: [],
        insumosConsumidos: [],
        historicoStatus: [
          {
            id: 1,
            osId: body.osId,
            statusAnterior: null,
            statusNovo: 'recebida',
            usuarioId: 42,
            criadoEm: expect.any(String) as string,
          },
        ],
      });
    });

    it('repassa o token do usuário às consultas do monolito', async () => {
      const context = app.get(AccessTokenContext);
      const seen: (string | undefined)[] = [];
      jest.spyOn(registry, 'findMechanic').mockImplementation(async () => {
        await Promise.resolve();
        seen.push(context.current());
        return mechanic;
      });
      await call('post', BASE, openBody);
      await call('post', BASE, openBody, admin);
      expect(seen).toEqual([staff, admin]);
    });

    it.each([
      ['sem corpo', {}],
      ['mecânico textual', { ...openBody, mecanicoId: '7' }],
      ['mecânico zero', { ...openBody, mecanicoId: 0 }],
      ['mecânico fracionado', { ...openBody, mecanicoId: 1.5 }],
      ['mecânico acima do limite', { ...openBody, mecanicoId: 2_147_483_648 }],
      ['cliente inválido', { ...openBody, clienteId: 'x' }],
      ['veículo inválido', { ...openBody, veiculoId: '../x' }],
      ['campo desconhecido', { ...openBody, status: 'finalizada' }],
    ])('recusa %s', async (_, body) => {
      await call('post', BASE, body).expect(400);
      expect(orders.stored.size).toBe(0);
    });

    it('recusa JSON malformado', () =>
      request(app.getHttpServer())
        .post(BASE)
        .set('authorization', `Bearer ${staff}`)
        .set('content-type', 'application/json')
        .send('{')
        .expect(400));

    it.each([
      [401, new UpstreamUnauthorizedException()],
      [403, new UpstreamForbiddenException()],
      [503, new UpstreamUnavailableException()],
    ])('responde %i quando o monolito falha', async (statusCode, error) => {
      jest.spyOn(registry, 'findMechanic').mockRejectedValue(error);
      const res = await call('post', BASE, openBody).expect(statusCode);
      expect(res.body).toEqual({
        statusCode,
        error: error.name,
        message: error.message,
      });
    });

    it('responde 404 para mecânico inexistente', () => {
      registry.mechanic = null;
      return call('post', BASE, openBody).expect(404);
    });

    it('não expõe erro inesperado', async () => {
      jest
        .spyOn(registry, 'findMechanic')
        .mockRejectedValue(new Error('detalhe interno'));
      const res = await call('post', BASE, openBody).expect(500);
      expect(JSON.stringify(res.body)).not.toContain('interno');
    });
  });

  describe('consulta', () => {
    it.each(SERVICE_ORDER_STATUSES)('traduz o status %s', async (status) => {
      seed(status);
      const res = await call('get', `${BASE}/${ID}`).expect(200);
      expect(res.body).toMatchObject({ status: PUBLIC_STATUS[status] });
    });

    it('apresenta os itens por tipo e o total', async () => {
      const build = (type: 'SERVICE' | 'PART' | 'SUPPLY', cents: number) =>
        buildItem({ type, quantity: 2, unitPrice: Money.fromCents(cents) });
      seed('RECEIVED', {
        items: [
          build('SERVICE', 1000),
          build('PART', 1990),
          build('SUPPLY', 5),
        ],
      });
      const res = await call('get', `${BASE}/${ID}`);
      expect(res.body).toMatchObject({
        valorFinal: 59.9,
        servicosRealizados: [
          { servicoId: 1, descricao: 'Filtro', quantidade: 2, valor: 10 },
        ],
        pecasUtilizadas: [{ pecaId: 1, nome: 'Filtro', qtd: 2, valor: 19.9 }],
        insumosConsumidos: [
          { insumoId: 1, nome: 'Filtro', qtdConsumida: 2, valor: 0.05 },
        ],
      });
    });

    it('responde 404 e 400', async () => {
      const res = await call('get', UNKNOWN).expect(404);
      expect(res.body).toMatchObject({
        statusCode: 404,
        error: 'ServiceOrderNotFoundException',
      });
      await call('get', `${BASE}/abc`).expect(400);
    });

    it('lista com filtros, sem finalizadas por padrão', async () => {
      const ids = [randomUUID(), randomUUID(), randomUUID()];
      seed('RECEIVED', { id: ids[0] });
      seed('IN_EXECUTION', {
        id: ids[1],
        customer: { ...customer, id: CUSTOMER_ID },
      });
      seed('FINISHED', { id: ids[2] });
      const list = async (query = '') =>
        (
          (await call('get', `${BASE}${query}`).expect(200)).body as {
            osId: string;
          }[]
        ).map(({ osId }) => osId);
      expect(await list()).toEqual([ids[1], ids[0]]);
      expect(await list('?status=&clienteId=')).toEqual([ids[1], ids[0]]);
      expect(await list('?status=finalizada')).toEqual([ids[2]]);
      expect(await list(`?clienteId=${CUSTOMER_ID}`)).toEqual([ids[1]]);
      expect(await list('?outro=1')).toHaveLength(2);
    });

    it.each([
      '?status=FINISHED',
      '?status=x',
      '?status=recebida&status=finalizada',
      '?clienteId=x',
      '?clienteId=%00',
    ])('recusa o filtro %s', (query) =>
      call('get', `${BASE}${query}`).expect(400),
    );

    it('informa o tempo médio', async () => {
      orders.averageMs = 5_400_000;
      const res = await call('get', `${BASE}/metricas/tempo-medio`).expect(200);
      expect(res.body).toEqual({
        tempoMedioMs: 5_400_000,
        tempoMedioMinutos: 90,
        tempoMedioHoras: 1.5,
      });
    });
  });

  describe('status', () => {
    it('avança e registra quem avançou', async () => {
      seed('RECEIVED');
      const res = await call('patch', `${BASE}/${ID}/status`, {
        status: 'em_diagnostico',
      }).expect(200);
      expect(res.body).toMatchObject({
        status: 'em_diagnostico',
        historicoStatus: [{ statusNovo: 'em_diagnostico', usuarioId: 42 }],
      });
    });

    it.each([
      {},
      { status: 'IN_DIAGNOSIS' },
      { status: 'finalizada' },
      { status: ['em_diagnostico'] },
      { status: 'em_diagnostico', usuarioId: 1 },
    ])('recusa %j', async (body) => {
      seed('RECEIVED');
      await call('patch', `${BASE}/${ID}/status`, body).expect(400);
    });

    it('responde 409 em alteração concorrente', async () => {
      seed('RECEIVED');
      jest
        .spyOn(orders, 'save')
        .mockRejectedValue(new ServiceOrderConflictException(ID));
      await call('patch', `${BASE}/${ID}/status`, {
        status: 'em_diagnostico',
      }).expect(409);
    });

    it('aprova o orçamento', async () => {
      seed('AWAITING_APPROVAL');
      const res = await call('post', `${BASE}/${ID}/aprovar-orcamento`);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        status: 'em_execucao',
        historicoStatus: [{ usuarioId: 42 }],
      });
      await call('post', `${BASE}/${ID}/aprovar-orcamento`).expect(400);
    });
  });

  describe('remoção', () => {
    it('remove sem corpo na resposta', async () => {
      seed('RECEIVED');
      const res = await call('delete', `${BASE}/${ID}`).expect(204);
      expect(res.text).toBe('');
      await call('get', `${BASE}/${ID}`).expect(404);
      expect(orders.history.get(ID)).toMatchObject([{ userId: 42 }]);
    });

    it('em execução exige administrador', async () => {
      seed('IN_EXECUTION');
      await call('delete', `${BASE}/${ID}`).expect(403);
      await call('delete', `${BASE}/${ID}`, undefined, admin).expect(204);
    });
  });

  describe.each([
    ['servicos', 'servicoId', 'quantidade', 'SERVICE', 'servicosRealizados'],
    ['pecas', 'pecaId', 'qtd', 'PART', 'pecasUtilizadas'],
    ['insumos', 'insumoId', 'qtdConsumida', 'SUPPLY', 'insumosConsumidos'],
  ] as const)('%s', (path, idField, quantityField, type, list) => {
    const url = `${BASE}/${ID}/${path}`;

    it('inclui e remove', async () => {
      seed('RECEIVED');
      const added = await call('post', url, {
        [idField]: 1,
        [quantityField]: 3,
      }).expect(201);
      expect(added.body).toMatchObject({
        [list]: [{ [idField]: 1, [quantityField]: 3, valor: 19.9 }],
        valorFinal: 59.7,
        historicoStatus: [],
      });
      expect(catalog.calls).toEqual([[type, 1]]);
      const removed = await call('delete', `${url}/1`).expect(200);
      expect(removed.body).toMatchObject({ [list]: [], valorFinal: 0 });
      await call('delete', `${url}/1`).expect(404);
    });

    it.each([
      {},
      { [idField]: 0, [quantityField]: 1 },
      { [idField]: 2_147_483_648, [quantityField]: 1 },
      { [idField]: 1, [quantityField]: 0 },
      { [idField]: 1, [quantityField]: 1.5 },
      { [idField]: 1, [quantityField]: '1' },
      { [idField]: 1, [quantityField]: 2_147_483_648 },
      { [idField]: 1, [quantityField]: 1, valor: 0.01 },
    ])('recusa %j', async (body) => {
      seed('RECEIVED');
      await call('post', url, body).expect(400);
    });

    it.each(['0', '-1', '1.5', 'x', '1e3', '2147483648'])(
      'recusa remover o id %s',
      async (id) => {
        seed('RECEIVED');
        await call('delete', `${url}/${id}`).expect(400);
      },
    );

    it('não altera itens depois do diagnóstico', async () => {
      seed('AWAITING_APPROVAL', { items: [buildItem({ type })] });
      await call('post', url, { [idField]: 1, [quantityField]: 1 }).expect(400);
      await call('delete', `${url}/1`).expect(400);
    });
  });

  describe('consulta pública', () => {
    const url = `/publico/ordens-servico/${ID}`;
    const get = (path: string) => request(app.getHttpServer()).get(path);

    it.each(['111.444.777-35', '11144477735'])(
      'aceita o documento %s sem token',
      async (document) => {
        seed('RECEIVED');
        const res = await get(`${url}?numDocumento=${document}`).expect(200);
        expect(res.body).toMatchObject({ osId: ID, historicoStatus: [] });
      },
    );

    it('não revela o usuário do histórico', async () => {
      const opened = await call('post', BASE, openBody);
      const { osId } = opened.body as { osId: string };
      const res = await get(
        `/publico/ordens-servico/${osId}?numDocumento=${customer.document}`,
      ).expect(200);
      expect(res.body).toMatchObject({
        historicoStatus: [{ statusNovo: 'recebida', usuarioId: null }],
      });
    });

    it.each([
      ['', 400],
      ['?numDocumento=', 400],
      ['?numDocumento=%20', 400],
      ['?numDocumento=1&numDocumento=2', 400],
      ['?numDocumento=...', 403],
      ['?numDocumento=00000000000', 403],
    ])('"%s" responde %i', async (query, status) => {
      seed('RECEIVED');
      const res = await get(`${url}${query}`).expect(status);
      expect(JSON.stringify(res.body)).not.toContain('11144477735');
    });

    it('responde 404 para OS inexistente', () =>
      get(
        `/publico/ordens-servico/${randomUUID()}?numDocumento=11144477735`,
      ).expect(404));
  });

  describe('Swagger e CORS', () => {
    type Operation = { security?: unknown; responses: Record<string, unknown> };
    type Document = { paths: Record<string, Record<string, Operation>> };

    it('documenta as rotas e quais exigem token', async () => {
      const res = await request(app.getHttpServer())
        .get('/docs-json')
        .expect(200);
      const { paths } = res.body as Document;
      const operations = Object.entries(paths).flatMap(([path, methods]) =>
        Object.entries(methods).map(
          ([method, operation]) =>
            [`${method} ${path}`, Boolean(operation.security)] as const,
        ),
      );
      expect(Object.fromEntries(operations)).toEqual({
        'post /ordens-servico': true,
        'get /ordens-servico': true,
        'get /ordens-servico/metricas/tempo-medio': true,
        'get /ordens-servico/{id}': true,
        'delete /ordens-servico/{id}': true,
        'patch /ordens-servico/{id}/status': true,
        'post /ordens-servico/{id}/aprovar-orcamento': true,
        'post /ordens-servico/{id}/servicos': true,
        'delete /ordens-servico/{id}/servicos/{servicoId}': true,
        'post /ordens-servico/{id}/pecas': true,
        'delete /ordens-servico/{id}/pecas/{pecaId}': true,
        'post /ordens-servico/{id}/insumos': true,
        'delete /ordens-servico/{id}/insumos/{insumoId}': true,
        'get /publico/ordens-servico/{id}': false,
      });
      expect(
        Object.keys(paths['/ordens-servico'].post.responses).sort(),
      ).toEqual(['201', '400', '401', '403', '404', '503']);
    });

    it('serve a página do Swagger', () =>
      request(app.getHttpServer()).get('/docs').expect(200));

    it('libera apenas a origem configurada', async () => {
      const res = await request(app.getHttpServer())
        .options(BASE)
        .set('origin', 'http://evil.test')
        .set('access-control-request-method', 'PATCH')
        .expect(204);
      expect(res.headers['access-control-allow-origin']).toBe(
        'http://front.test',
      );
      expect(res.headers['access-control-allow-methods']).toContain('PATCH');
    });
  });
});
