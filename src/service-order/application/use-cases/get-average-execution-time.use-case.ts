import { ServiceOrderRepository } from '../../domain/service-order.repository';

export type AverageExecutionTime = {
  milliseconds: number;
  minutes: number;
  hours: number;
};

export class GetAverageExecutionTimeUseCase {
  constructor(private readonly orders: ServiceOrderRepository) {}

  async execute(): Promise<AverageExecutionTime> {
    const milliseconds = await this.orders.averageExecutionTimeMs();
    return {
      milliseconds,
      minutes: milliseconds / 60_000,
      hours: milliseconds / 3_600_000,
    };
  }
}
