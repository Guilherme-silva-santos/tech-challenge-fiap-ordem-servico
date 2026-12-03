import type { UnitOfWork } from '../ports/unit-of-work';
import type { ChoreographedSaga } from './choreographed-saga';
import type { InboundSagaEvent } from './saga-events';

export class HandleSagaEventUseCase {
  constructor(
    private readonly saga: ChoreographedSaga,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  execute(event: InboundSagaEvent): Promise<void> {
    return this.unitOfWork.run(() => this.saga.handle(event));
  }
}
