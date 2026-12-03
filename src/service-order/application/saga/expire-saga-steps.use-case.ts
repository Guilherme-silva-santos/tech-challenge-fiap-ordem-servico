import type { UnitOfWork } from '../ports/unit-of-work';
import type { ChoreographedSaga, SagaLogger } from './choreographed-saga';
import type { SagaStateRepository } from './saga-state.repository';

const BATCH_SIZE = 50;

export class ExpireSagaStepsUseCase {
  constructor(
    private readonly saga: ChoreographedSaga,
    private readonly states: SagaStateRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly logger: SagaLogger,
  ) {}

  async execute(now: Date = new Date()): Promise<number> {
    const expired = await this.states.findExpired(now, BATCH_SIZE);
    let failures = 0;
    for (const orderId of expired) {
      try {
        await this.unitOfWork.run(() => this.saga.expire(orderId, now));
      } catch (error) {
        failures += 1;
        this.logger.warn(
          `Falha ao expirar a saga da OS ${orderId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return expired.length - failures;
  }
}
