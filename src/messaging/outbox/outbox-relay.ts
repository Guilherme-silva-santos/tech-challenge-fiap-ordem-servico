import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { AppMetrics } from '../../observability/app-metrics';
import { errorMessage } from '../error-message';
import { MessagePublisher } from '../message-publisher';
import { MessagingConfig } from '../messaging.config';
import { OutboxStore } from './outbox.store';

const BATCH_SIZE = 50;

@Injectable()
export class OutboxRelay implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelay.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private failing = false;

  constructor(
    private readonly outbox: OutboxStore,
    private readonly publisher: MessagePublisher,
    private readonly config: MessagingConfig,
    metrics: AppMetrics,
  ) {
    metrics.observeOutboxPending(() => this.outbox.countPending());
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      void this.flush();
    }, this.config.outboxPollIntervalMs);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }

  async flush(): Promise<void> {
    if (this.running) await this.running;
    this.running = this.drain().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async drain(): Promise<void> {
    try {
      let published: number;
      do {
        published = await this.outbox.publishPending(BATCH_SIZE, (record) =>
          this.publisher.publish(
            record.destination,
            record.envelope,
            record.traceContext,
          ),
        );
      } while (published === BATCH_SIZE);
      if (this.failing) this.logger.log('Publicação do outbox normalizada');
      this.failing = false;
    } catch (error) {
      if (!this.failing) {
        this.logger.error(`Falha ao publicar o outbox: ${errorMessage(error)}`);
      }
      this.failing = true;
    }
  }
}
