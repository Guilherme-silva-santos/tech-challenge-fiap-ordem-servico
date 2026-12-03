import { Logger } from '@nestjs/common';
import {
  dropConnection,
  FakeWorkshopApi,
  neverRespond,
  notFound,
  respond,
  stallBody,
  type WorkshopBehavior,
} from '../../../../test/support/fake-workshop-api';
import { createTestMetrics } from '../../../../test/support/telemetry';
import { AccessTokenContext } from './access-token.context';
import { WorkshopApiClient } from './workshop-api.client';
import { WorkshopCatalogGateway } from './workshop-catalog.gateway';
import { WorkshopRegistryGateway } from './workshop-registry.gateway';
import { WorkshopConfig } from './workshop.config';

const user = { idUsuario: 7, nome: 'Maria', email: 'm@workshop.test' };
const car = {
  veiculoId: 'vehicle-1',
  placa: 'ABC1D23',
  marca: 'Fiat',
  modelo: 'Uno',
};
const client = {
  clienteId: 'customer-1',
  nome: 'Ana',
  numDocumento: '11144477735',
  veiculos: [
    { ...car, deletadoEm: null },
    { ...car, veiculoId: 'vehicle-2', deletadoEm: '2026-01-01T00:00:00Z' },
  ],
};
const part = { pecaId: 1, nome: 'Filtro', qtdEstoque: 5, valorUn: 19.9 };

const TIMEOUT_MS = 100;
const RESET_MS = 300;
const unavailable = { kind: 'UNAVAILABLE' };

describe('gateways do monolito', () => {
  const api = new FakeWorkshopApi();
  const context = new AccessTokenContext();
  let clientApi: WorkshopApiClient;
  let registry: WorkshopRegistryGateway;
  let catalog: WorkshopCatalogGateway;
  let logs: jest.SpyInstance[];

  let telemetry: ReturnType<typeof createTestMetrics>;

  const build = (baseUrl: string) => {
    telemetry = createTestMetrics();
    const { metrics } = telemetry;
    clientApi = new WorkshopApiClient(
      new WorkshopConfig({
        WORKSHOP_API_BASE_URL: baseUrl,
        WORKSHOP_API_TIMEOUT_MS: String(TIMEOUT_MS),
        WORKSHOP_API_BREAKER_RESET_MS: String(RESET_MS),
      }),
      context,
      metrics,
    );
    registry = new WorkshopRegistryGateway(clientApi);
    catalog = new WorkshopCatalogGateway(clientApi);
  };
  const withToken = <T>(callback: () => T, token = 'user-token') =>
    context.run(token, callback);
  const findMechanic = () => withToken(() => registry.findMechanic(7));
  const findPart = () => withToken(() => catalog.findItem('PART', 1));
  const wait = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  const failTimes = async (times: number) => {
    for (let i = 0; i < times; i += 1) {
      await expect(findMechanic()).rejects.toMatchObject(unavailable);
    }
  };

  beforeAll(() => api.start());
  afterAll(() => api.stop());

  beforeEach(() => {
    api.reset();
    logs = (['log', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation(),
    );
    build(api.baseUrl);
  });

  afterEach(() => {
    clientApi.onModuleDestroy();
    jest.restoreAllMocks();
  });

  describe('consultas', () => {
    it('busca o mecânico repassando o JWT de quem chamou', async () => {
      api.on('/usuarios/7', respond(200, user));
      expect(await findMechanic()).toEqual({ id: 7, name: 'Maria' });
      expect(api.requests).toEqual([
        { path: '/usuarios/7', authorization: 'Bearer user-token' },
      ]);
    });

    it('não mistura tokens de requisições simultâneas', async () => {
      api.otherwise(respond(200, user));
      await Promise.all(
        ['a', 'b', 'c'].map((token, index) =>
          withToken(() => registry.findMechanic(index + 1), token),
        ),
      );
      expect(
        api.requests.map((r) => `${r.path} ${r.authorization}`).sort(),
      ).toEqual([
        '/usuarios/1 Bearer a',
        '/usuarios/2 Bearer b',
        '/usuarios/3 Bearer c',
      ]);
    });

    it('busca o cliente sem os veículos removidos', async () => {
      api.on('/clientes/customer-1', respond(200, client));
      expect(
        await withToken(() => registry.findCustomer('customer-1')),
      ).toEqual({
        id: 'customer-1',
        name: 'Ana',
        document: '11144477735',
        vehicles: [
          { id: 'vehicle-1', plate: 'ABC1D23', brand: 'Fiat', model: 'Uno' },
        ],
      });
    });

    it('informa se o veículo existe', async () => {
      api.on('/veiculos/vehicle-1', respond(200, car));
      const exists = (id: string) =>
        withToken(() => registry.vehicleExists(id));
      expect(await exists('vehicle-1')).toBe(true);
      expect(await exists('vehicle-9')).toBe(false);
    });

    it.each([
      ['PART', '/pecas/1', part, 5],
      ['SUPPLY', '/insumos/1', { ...part, insumoId: 1 }, 5],
      [
        'SERVICE',
        '/servico/1',
        { servicoId: 1, descricao: 'Filtro', valor: 19.9 },
        null,
      ],
    ] as const)('busca %s em %s', async (type, path, body, availableStock) => {
      api.on(path, respond(200, body));
      const item = await withToken(() => catalog.findItem(type, 1));
      expect(item).toMatchObject({ id: 1, name: 'Filtro', availableStock });
      expect(item?.unitPrice.cents).toBe(1990);
    });

    it.each([0, -1, 1.5, 2_147_483_648, NaN])(
      'não consulta o id numérico inválido %s',
      async (id) => {
        expect(await withToken(() => registry.findMechanic(id))).toBeNull();
        expect(await withToken(() => catalog.findItem('PART', id))).toBeNull();
        expect(api.requests).toHaveLength(0);
      },
    );

    it.each(['', '.', '..', '../usuarios/1', 'a/b', 'a?b', 'a%2Fb', 'a b'])(
      'não consulta o id de cliente inválido "%s"',
      async (id) => {
        expect(await withToken(() => registry.findCustomer(id))).toBeNull();
        expect(api.requests).toHaveLength(0);
      },
    );
  });

  describe('erros do monolito', () => {
    it('não chama o monolito sem token', async () => {
      await expect(registry.findMechanic(7)).rejects.toMatchObject({
        kind: 'UNAUTHORIZED',
      });
      expect(api.requests).toHaveLength(0);
    });

    it.each([
      [401, 'UNAUTHORIZED'],
      [403, 'FORBIDDEN'],
      [400, 'UNAVAILABLE'],
      [500, 'UNAVAILABLE'],
    ])('traduz HTTP %i para %s', async (status, kind) => {
      api.otherwise(respond(status, {}));
      await expect(findMechanic()).rejects.toMatchObject({ kind });
    });

    it('devolve nulo quando o registro não existe', async () => {
      expect(await findMechanic()).toBeNull();
    });

    it.each([
      ['rota inexistente', { message: 'Cannot GET /usuarios/7' }],
      ['página de proxy', '<html></html>'],
      ['corpo nulo', 'null'],
    ])('não confunde 404 de %s com registro ausente', async (_, body) => {
      api.otherwise(respond(404, body));
      await expect(findMechanic()).rejects.toMatchObject(unavailable);
    });

    it('não segue redirecionamento com o token', async () => {
      const leaked = jest.fn<void, Parameters<WorkshopBehavior>>(
        respond(200, user),
      );
      api.on('/leak', leaked);
      api.otherwise((_, response) => {
        response.writeHead(302, { location: '/leak' });
        response.end();
      });
      await expect(findMechanic()).rejects.toMatchObject(unavailable);
      expect(leaked).not.toHaveBeenCalled();
    });

    it.each([
      ['texto', 'oops'],
      ['lista', []],
      ['sem nome', { ...part, nome: undefined }],
      ['nome vazio', { ...part, nome: '' }],
      ['id textual', { ...part, pecaId: '1' }],
      ['estoque fracionado', { ...part, qtdEstoque: 1.5 }],
      ['preço negativo', { ...part, valorUn: -1 }],
      ['preço com três casas', { ...part, valorUn: 1.005 }],
      ['preço nulo', { ...part, valorUn: null }],
    ])('recusa resposta malformada: %s', async (_, body) => {
      api.otherwise(respond(200, body));
      await expect(findPart()).rejects.toMatchObject(unavailable);
    });

    it.each([undefined, 'x', [null]])(
      'recusa lista de veículos malformada: %j',
      async (veiculos) => {
        api.otherwise(respond(200, { ...client, veiculos }));
        await expect(
          withToken(() => registry.findCustomer('customer-1')),
        ).rejects.toMatchObject(unavailable);
      },
    );

    it('não registra o token nos logs', async () => {
      api.otherwise(dropConnection);
      await failTimes(4);
      const output = JSON.stringify(
        logs.map((log) => log.mock.calls as unknown),
      );
      expect(output).toContain('usuarios');
      expect(output).not.toContain('user-token');
    });
  });

  describe('circuit breaker', () => {
    it.each<[string, WorkshopBehavior]>([
      ['fora do ar', dropConnection],
      ['sem responder', neverRespond],
      ['com corpo travado', stallBody],
      ['com erro 500', respond(500, {})],
      ['sobrecarregado', respond(429, {})],
      ['com resposta malformada', respond(200, {})],
    ])('abre com o monolito %s e para de chamá-lo', async (_, behavior) => {
      api.otherwise(behavior);
      await failTimes(3);
      const calls = api.requests.length;
      const startedAt = performance.now();
      await failTimes(5);
      expect(performance.now() - startedAt).toBeLessThan(TIMEOUT_MS);
      expect(api.requests).toHaveLength(calls);
    });

    it('abre quando a conexão é recusada', async () => {
      const closed = new FakeWorkshopApi();
      await closed.start();
      const { baseUrl } = closed;
      await closed.stop();
      build(baseUrl);
      await failTimes(4);
      expect(logs[2]).toHaveBeenCalledWith(
        'Circuito aberto: workshop.usuarios',
      );
    });

    it('respeita o tempo limite de cada chamada', async () => {
      api.otherwise(neverRespond);
      const startedAt = performance.now();
      await failTimes(1);
      expect(performance.now() - startedAt).toBeLessThan(TIMEOUT_MS * 5);
    });

    it('não abre antes do mínimo de chamadas', async () => {
      api.otherwise(respond(500, {}));
      await failTimes(2);
      api.otherwise(respond(200, user));
      expect(await findMechanic()).toMatchObject({ id: 7 });
    });

    it.each([
      [400, 'UNAVAILABLE'],
      [401, 'UNAUTHORIZED'],
      [403, 'FORBIDDEN'],
    ])('HTTP %i repetido não abre o circuito', async (status, kind) => {
      api.otherwise(respond(status, {}));
      for (let i = 0; i < 6; i += 1) {
        await expect(findMechanic()).rejects.toMatchObject({ kind });
      }
      expect(api.requests).toHaveLength(6);
    });

    it('registro inexistente repetido não abre o circuito', async () => {
      api.otherwise(notFound);
      for (let i = 0; i < 6; i += 1) expect(await findMechanic()).toBeNull();
      expect(api.requests).toHaveLength(6);
    });

    it('isola os recursos: usuários abertos não bloqueiam peças', async () => {
      api.on('/usuarios/7', respond(500, {}));
      api.on('/pecas/1', respond(200, part));
      await failTimes(4);
      expect(await findPart()).toMatchObject({ id: 1 });
    });

    it('fecha quando o monolito volta', async () => {
      api.otherwise(respond(500, {}));
      await failTimes(4);
      api.otherwise(respond(200, user));
      await failTimes(1);
      await wait(RESET_MS + 100);
      expect(await findMechanic()).toMatchObject({ id: 7 });
      expect(await findMechanic()).toMatchObject({ id: 7 });
      expect(logs[0]).toHaveBeenCalledWith(
        'Circuito fechado: workshop.usuarios',
      );
    });

    it('em teste deixa passar uma só chamada e reabre se ela falhar', async () => {
      api.otherwise(respond(500, {}));
      await failTimes(3);
      await wait(RESET_MS + 100);
      const calls = api.requests.length;
      await Promise.all([failTimes(1), failTimes(1), failTimes(1)]);
      await failTimes(2);
      expect(api.requests).toHaveLength(calls + 1);
    });

    it('expõe o estado de cada circuito e o resultado das chamadas', async () => {
      api.on('/usuarios/7', respond(500, {}));
      api.on('/pecas/1', respond(200, part));
      api.on('/clientes/x', notFound);
      api.on('/veiculos/v', respond(403, {}));
      await failTimes(4);
      await findPart();
      await withToken(() => registry.findCustomer('x'));
      await withToken(() => registry.vehicleExists('v')).catch(() => undefined);
      const states = await telemetry.read('workshop.circuit_breaker.state');
      expect(
        Object.fromEntries(
          states.map(({ attributes, value }) => [attributes.resource, value]),
        ),
      ).toEqual({ usuarios: 2, pecas: 0, clientes: 0, veiculos: 0 });
      const requests = await telemetry.read('workshop.requests');
      expect(
        Object.fromEntries(
          requests.map(({ attributes, value }) => [
            `${String(attributes.resource)} ${String(attributes.outcome)}`,
            value,
          ]),
        ),
      ).toEqual({
        'usuarios failure': 3,
        'usuarios short_circuited': 1,
        'pecas success': 1,
        'clientes not_found': 1,
        'veiculos rejected': 1,
      });
      await wait(RESET_MS + 100);
      const halfOpen = await telemetry.read('workshop.circuit_breaker.state');
      expect(
        halfOpen.find(({ attributes }) => attributes.resource === 'usuarios')
          ?.value,
      ).toBe(1);
    });

    it('recusa chamadas depois de encerrado', async () => {
      api.otherwise(respond(200, user));
      await findMechanic();
      clientApi.onModuleDestroy();
      await expect(findMechanic()).rejects.toMatchObject(unavailable);
      expect(api.requests).toHaveLength(1);
    });
  });
});
