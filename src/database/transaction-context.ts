import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from './prisma.service';

const TRANSACTION_OPTIONS = { maxWait: 5_000, timeout: 30_000 };

@Injectable()
export class TransactionContext {
  private readonly storage = new AsyncLocalStorage<Prisma.TransactionClient>();

  constructor(private readonly prisma: PrismaService) {}

  client(): Prisma.TransactionClient {
    return this.storage.getStore() ?? this.prisma;
  }

  get active(): boolean {
    return this.storage.getStore() !== undefined;
  }

  run<T>(
    work: () => Promise<T>,
    options: { isolationLevel?: Prisma.TransactionIsolationLevel } = {},
  ): Promise<T> {
    if (this.active) return work();
    return this.prisma.$transaction((tx) => this.storage.run(tx, work), {
      ...TRANSACTION_OPTIONS,
      ...options,
    });
  }
}
