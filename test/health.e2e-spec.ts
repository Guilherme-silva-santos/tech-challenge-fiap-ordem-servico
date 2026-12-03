import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';

describe('health (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(() => app.close());

  it('GET /health/live responde ok', async () => {
    const res = await request(app.getHttpServer())
      .get('/health/live')
      .expect(200);
    expect(res.body).toMatchObject({ status: 'ok' });
  });

  it('GET /health/ready consulta o Postgres e informa a mensageria', async () => {
    const res = await request(app.getHttpServer())
      .get('/health/ready')
      .expect(200);
    expect(res.body).toMatchObject({
      info: {
        database: { status: 'up' },
        messaging: { status: 'up', driver: 'memory', connected: true },
      },
    });
  });

  it('o exemplo do template não é mais exposto', async () => {
    await request(app.getHttpServer())
      .post('/hello')
      .send({ name: 'x' })
      .expect(404);
  });
});
