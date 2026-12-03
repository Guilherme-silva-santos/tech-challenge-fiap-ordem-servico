import type { SagaState } from './saga-state';

export abstract class SagaStateRepository {
  abstract lock(orderId: string): Promise<SagaState | null>;
  abstract save(state: SagaState): Promise<void>;
  abstract findExpired(now: Date, limit: number): Promise<string[]>;
}
