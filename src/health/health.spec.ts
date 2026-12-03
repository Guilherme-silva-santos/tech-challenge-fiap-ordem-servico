import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../database/prisma.service';
import { MessagingConfig } from '../messaging/messaging.config';
import { MessagingStatus } from '../messaging/messaging-status';
import { DatabaseHealthIndicator } from './database.health';
import { HealthController } from './health.controller';
import { MessagingHealthIndicator } from './messaging.health';

describe('HealthController', () => {
  let controller: HealthController;
  const queryRaw = jest.fn();

  beforeEach(async () => {
    queryRaw.mockReset().mockResolvedValue([]);
    const moduleRef = await Test.createTestingModule({
      imports: [TerminusModule.forRoot({ logger: false })],
      controllers: [HealthController],
      providers: [
        MessagingHealthIndicator,
        DatabaseHealthIndicator,
        { provide: MessagingConfig, useValue: new MessagingConfig({}) },
        { provide: MessagingStatus, useValue: { isConnected: () => false } },
        { provide: PrismaService, useValue: { $queryRaw: queryRaw } },
      ],
    }).compile();
    controller = moduleRef.get(HealthController);
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  it('live não depende do banco', async () => {
    queryRaw.mockRejectedValue(new Error('offline'));
    const result = await controller.live();
    expect(result.status).toBe('ok');
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('ready informa banco e mensageria', async () => {
    const result = await controller.ready();
    expect(result.info).toEqual({
      database: { status: 'up' },
      messaging: { status: 'up', driver: 'memory', connected: false },
    });
  });

  it('ready falha sem expor o erro do banco', async () => {
    queryRaw.mockRejectedValue(new Error('secret-host offline'));
    const error: unknown = await controller.ready().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    const response = (error as ServiceUnavailableException).getResponse();
    expect(response).toMatchObject({ error: { database: { status: 'down' } } });
    expect(JSON.stringify(response)).not.toContain('secret-host');
  });

  it('ready falha quando o banco não responde no prazo', async () => {
    jest.useFakeTimers();
    try {
      queryRaw.mockReturnValue(new Promise(() => undefined));
      const expectation = expect(controller.ready()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      await jest.advanceTimersByTimeAsync(2000);
      await expectation;
    } finally {
      jest.useRealTimers();
    }
  });
});
