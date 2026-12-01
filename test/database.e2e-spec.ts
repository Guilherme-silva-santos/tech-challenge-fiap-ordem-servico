import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../src/database/prisma.service';

const orderData = {
  mechanicId: 1,
  mechanicName: 'Mecânico',
  customerId: 'customer-1',
  customerName: 'Cliente',
  customerDocument: '00000000000',
  vehicleId: 'vehicle-1',
  vehiclePlate: 'ABC1D23',
  vehicleBrand: 'Marca',
  vehicleModel: 'Modelo',
};

const itemData = {
  type: 'PART' as const,
  catalogItemId: 1,
  name: 'Filtro',
  quantity: 2,
  unitPrice: new Prisma.Decimal('19.90'),
};

describe('database schema (e2e)', () => {
  const prisma = new PrismaService();

  beforeAll(() => prisma.onModuleInit());

  afterEach(async () => {
    await prisma.serviceOrderItem.deleteMany();
    await prisma.serviceOrderStatusHistory.deleteMany();
    await prisma.serviceOrder.deleteMany();
    await prisma.outboxMessage.deleteMany();
    await prisma.processedMessage.deleteMany();
  });

  afterAll(() => prisma.onModuleDestroy());

  it('aplica os defaults da OS', async () => {
    const order = await prisma.serviceOrder.create({ data: orderData });
    expect(order).toMatchObject({
      status: 'RECEIVED',
      version: 0,
      deletedAt: null,
    });
    expect(order.totalAmount.toFixed(2)).toBe('0.00');
  });

  it('guarda snapshot dos itens e histórico', async () => {
    const order = await prisma.serviceOrder.create({
      data: {
        ...orderData,
        items: { create: itemData },
        statusHistory: { create: { newStatus: 'RECEIVED', userId: 1 } },
      },
      include: { items: true, statusHistory: true },
    });
    expect(order.items[0].unitPrice.toFixed(2)).toBe('19.90');
    expect(order.statusHistory[0]).toMatchObject({
      previousStatus: null,
      newStatus: 'RECEIVED',
    });
  });

  it('permite o mesmo id de catálogo em tipos diferentes', async () => {
    const order = await prisma.serviceOrder.create({
      data: {
        ...orderData,
        items: { create: [itemData, { ...itemData, type: 'SUPPLY' }] },
      },
      include: { items: true },
    });
    expect(order.items).toHaveLength(2);
  });

  it.each([
    ['quantidade zero', { quantity: 0 }],
    ['preço negativo', { unitPrice: new Prisma.Decimal(-1) }],
  ])('rejeita item com %s', async (_, invalid) => {
    const order = await prisma.serviceOrder.create({ data: orderData });
    await expect(
      prisma.serviceOrderItem.create({
        data: { ...itemData, ...invalid, serviceOrderId: order.id },
      }),
    ).rejects.toThrow(/check constraint/i);
  });

  it('rejeita total negativo', async () => {
    await expect(
      prisma.serviceOrder.create({ data: { ...orderData, totalAmount: -1 } }),
    ).rejects.toThrow(/check constraint/i);
  });

  it('rejeita item de OS inexistente', async () => {
    await expect(
      prisma.serviceOrderItem.create({
        data: { ...itemData, serviceOrderId: randomUUID() },
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
  });

  it('impede apagar OS com histórico', async () => {
    const order = await prisma.serviceOrder.create({
      data: {
        ...orderData,
        statusHistory: { create: { newStatus: 'RECEIVED' } },
      },
    });
    await expect(
      prisma.serviceOrder.delete({ where: { id: order.id } }),
    ).rejects.toMatchObject({ code: 'P2003' });
  });

  it('rejeita mensagem processada duplicada', async () => {
    const data = { messageId: randomUUID(), type: 'quote.approved' };
    await prisma.processedMessage.create({ data });
    await expect(
      prisma.processedMessage.create({ data }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('numera o outbox na ordem de inserção', async () => {
    const add = (type: string) =>
      prisma.outboxMessage.create({
        data: {
          messageId: randomUUID(),
          destination: 'workshop.events',
          type,
          version: 1,
          sagaId: 'saga',
          correlationId: 'correlation',
          payload: {},
          occurredAt: new Date(),
        },
      });
    const first = await add('first');
    const second = await add('second');
    expect(second.sequence > first.sequence).toBe(true);
  });

  it('desfaz OS e outbox juntos quando a transação falha', async () => {
    const id = randomUUID();
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.serviceOrder.create({ data: { ...orderData, id } });
        await tx.outboxMessage.create({
          data: {
            messageId: randomUUID(),
            destination: 'workshop.events',
            type: 'service-order.opened',
            version: 1,
            sagaId: id,
            correlationId: id,
            payload: {},
            occurredAt: new Date(),
          },
        });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await prisma.serviceOrder.count()).toBe(0);
    expect(await prisma.outboxMessage.count()).toBe(0);
  });
});
