import { SagaCoordinator } from '../saga/saga-coordinator';
import { UnitOfWork } from '../ports/unit-of-work';
import { randomUUID } from 'node:crypto';
import { ServiceOrder } from '../../domain/service-order.entity';
import {
  CustomerNotFoundException,
  MechanicNotFoundException,
  VehicleNotFoundException,
  VehicleOwnershipException,
} from '../../domain/service-order.exceptions';
import { ServiceOrderRepository } from '../../domain/service-order.repository';
import { RegistryGateway } from '../ports/registry.gateway';

export type OpenServiceOrderInput = {
  mechanicId: number;
  customerId: string;
  vehicleId: string;
  userId?: number;
};

export class OpenServiceOrderUseCase {
  constructor(
    private readonly orders: ServiceOrderRepository,
    private readonly registry: RegistryGateway,
    private readonly saga: SagaCoordinator,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  async execute(input: OpenServiceOrderInput): Promise<ServiceOrder> {
    const { mechanicId, customerId, vehicleId, userId } = input;

    const mechanic = await this.registry.findMechanic(mechanicId);
    if (!mechanic) throw new MechanicNotFoundException(mechanicId);

    const customer = await this.registry.findCustomer(customerId);
    if (!customer) throw new CustomerNotFoundException(customerId);

    const vehicle = customer.vehicles.find(({ id }) => id === vehicleId);
    if (!vehicle) {
      throw (await this.registry.vehicleExists(vehicleId))
        ? new VehicleOwnershipException(vehicleId, customerId)
        : new VehicleNotFoundException(vehicleId);
    }

    const order = ServiceOrder.open({
      id: randomUUID(),
      mechanic,
      customer: {
        id: customer.id,
        name: customer.name,
        document: customer.document,
      },
      vehicle,
      openedBy: userId ?? mechanicId,
    });
    await this.unitOfWork.run(async () => {
      await this.orders.save(order);
      await this.saga.opened(order);
    });
    return order;
  }
}
