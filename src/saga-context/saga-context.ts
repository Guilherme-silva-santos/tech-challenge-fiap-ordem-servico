import { AsyncLocalStorage } from 'node:async_hooks';

export type SagaContext = {
  sagaId: string;
  correlationId: string;
};

const storage = new AsyncLocalStorage<SagaContext>();

export function runInSagaContext<T>(context: SagaContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function currentSagaContext(): SagaContext | undefined {
  return storage.getStore();
}
