import { DATABASE_URL_ENV } from './database.config';
import { PrismaService } from './prisma.service';

describe('PrismaService', () => {
  const originalUrl = process.env[DATABASE_URL_ENV];

  beforeEach(() => {
    process.env[DATABASE_URL_ENV] = 'postgresql://localhost:1/unused_test';
  });

  afterEach(() => {
    if (originalUrl === undefined) delete process.env[DATABASE_URL_ENV];
    else process.env[DATABASE_URL_ENV] = originalUrl;
  });

  it('falha ao construir sem a URL do banco', () => {
    delete process.env[DATABASE_URL_ENV];
    expect(() => new PrismaService()).toThrow(DATABASE_URL_ENV);
  });

  it('conecta no início e desconecta no encerramento', async () => {
    const service = new PrismaService();
    const connect = jest.spyOn(service, '$connect').mockResolvedValue();
    const disconnect = jest.spyOn(service, '$disconnect').mockResolvedValue();

    await service.onModuleInit();
    expect(connect).toHaveBeenCalledTimes(1);
    await service.onModuleDestroy();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('propaga falha de conexão', async () => {
    const service = new PrismaService();
    jest.spyOn(service, '$connect').mockRejectedValue(new Error('offline'));
    await expect(service.onModuleInit()).rejects.toThrow('offline');
  });
});
