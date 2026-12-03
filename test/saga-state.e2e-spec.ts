import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/database/prisma.service';
import { TransactionContext } from '../src/database/transaction-context';
import { PrismaSagaStateRepository } from '../src/service-order/infrastructure/saga/prisma-saga-state.repository';

const order = {
  mechanicId: 1,
  mechanicName: 'M',
  customerId: 'c',
  customerName: 'C',
  customerDocument: '1',
  vehicleId: 'v',
  vehiclePlate: 'P',
  vehicleBrand: 'B',
  vehicleModel: 'M',
};

describe('PrismaSagaStateRepository (e2e)', () => {
  const prisma = new PrismaService();
  const transactions = new TransactionContext(prisma);
  const states = new PrismaSagaStateRepository(transactions);

  const seed = async (
    step: 'AWAITING_QUOTE' | 'COMPENSATED',
    deadlineAt: Date | null,
  ) => {
    const id = randomUUID();
    await prisma.serviceOrder.create({ data: { ...order, id } });
    await states.save({ orderId: id, step, deadlineAt, stockReserved: true });
    return id;
  };
  const clean = async () => {
    await prisma.serviceOrderSaga.deleteMany();
    await prisma.serviceOrder.deleteMany();
  };

  beforeAll(() => prisma.onModuleInit());
  beforeEach(clean);
  afterAll(async () => {
    await clean();
    await prisma.onModuleDestroy();
  });

  it('grava, atualiza e lê o estado travando a linha', async () => {
    const id = await seed('AWAITING_QUOTE', new Date('2026-01-01T00:00:00Z'));
    await states.save({
      orderId: id,
      step: 'COMPENSATED',
      deadlineAt: null,
      stockReserved: false,
    });
    expect(await transactions.run(() => states.lock(id))).toEqual({
      orderId: id,
      step: 'COMPENSATED',
      deadlineAt: null,
      stockReserved: false,
    });
    expect(await transactions.run(() => states.lock(randomUUID()))).toBeNull();
    expect(await states.lock('não-uuid')).toBeNull();
  });

  it('lista só sagas ativas com prazo vencido, da mais antiga para a mais nova', async () => {
    const late = await seed('AWAITING_QUOTE', new Date('2026-01-01T00:00:00Z'));
    const older = await seed(
      'AWAITING_QUOTE',
      new Date('2025-01-01T00:00:00Z'),
    );
    await seed('AWAITING_QUOTE', new Date('2027-01-01T00:00:00Z'));
    await seed('AWAITING_QUOTE', null);
    await seed('COMPENSATED', new Date('2025-01-01T00:00:00Z'));
    expect(
      await states.findExpired(new Date('2026-06-01T00:00:00Z'), 10),
    ).toEqual([older, late]);
    expect(
      await states.findExpired(new Date('2026-06-01T00:00:00Z'), 1),
    ).toEqual([older]);
  });

  it('trava a OS antes da saga, na mesma ordem do cancelamento via HTTP, sem deadlock', async () => {
    const id = await seed('AWAITING_QUOTE', null);
    let orderLocked: () => void = () => undefined;
    const orderLockTaken = new Promise<void>(
      (resolve) => (orderLocked = resolve),
    );

    const httpCancel = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE service_orders SET version = version + 1 WHERE id = ${id}::uuid`;
      orderLocked();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await tx.$queryRaw`SELECT order_id FROM service_order_sagas WHERE order_id = ${id}::uuid FOR UPDATE`;
    });
    await orderLockTaken;
    const eventHandling = transactions.run(async () => {
      await states.lock(id);
      await transactions.client()
        .$executeRaw`UPDATE service_orders SET version = version + 1 WHERE id = ${id}::uuid`;
    });

    await expect(
      Promise.all([httpCancel, eventHandling]),
    ).resolves.toBeDefined();
    expect(
      (await prisma.serviceOrder.findUniqueOrThrow({ where: { id } })).version,
    ).toBe(2);
  });
});
