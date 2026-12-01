import { Injectable } from '@nestjs/common';

export abstract class ProcessedMessageStore {
  abstract has(messageId: string): Promise<boolean>;
  abstract markProcessed(messageId: string): Promise<void>;
}

@Injectable()
export class InMemoryProcessedMessageStore extends ProcessedMessageStore {
  private readonly processed = new Set<string>();

  has(messageId: string): Promise<boolean> {
    return Promise.resolve(this.processed.has(messageId));
  }

  markProcessed(messageId: string): Promise<void> {
    this.processed.add(messageId);
    return Promise.resolve();
  }
}
