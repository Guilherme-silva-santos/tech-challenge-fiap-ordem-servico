import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { errorMessage } from '../../../messaging/error-message';
import { ExpireSagaStepsUseCase } from '../../application/saga/expire-saga-steps.use-case';
import { SagaConfig } from './saga.config';

@Injectable()
export class SagaTimeoutScheduler
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(SagaTimeoutScheduler.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    private readonly config: SagaConfig,
    private readonly expire: ExpireSagaStepsUseCase | null,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.enabled || !this.expire) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.config.checkIntervalMs);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }

  tick(): Promise<void> {
    if (this.running || !this.expire) return this.running ?? Promise.resolve();
    const expire = this.expire;
    this.running = expire
      .execute()
      .then((count) => {
        if (count > 0) this.logger.warn(`${count} saga(s) expirada(s)`);
      })
      .catch((error: unknown) =>
        this.logger.error(`Falha ao verificar prazos: ${errorMessage(error)}`),
      )
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }
}
