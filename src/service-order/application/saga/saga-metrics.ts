export abstract class SagaMetrics {
  abstract eventApplied(type: string): void;
  abstract eventIgnored(type: string): void;
  abstract eventDeferred(type: string): void;
  abstract compensated(trigger: string): void;
}

export class NoopSagaMetrics extends SagaMetrics {
  eventApplied(): void {}

  eventIgnored(): void {}

  eventDeferred(): void {}

  compensated(): void {}
}
