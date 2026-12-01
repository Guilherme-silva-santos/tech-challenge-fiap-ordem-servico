import type {
  CustomerSnapshot,
  MechanicSnapshot,
  VehicleSnapshot,
} from '../../domain/service-order.entity';

export type RegisteredCustomer = CustomerSnapshot & {
  vehicles: VehicleSnapshot[];
};

export abstract class RegistryGateway {
  abstract findMechanic(id: number): Promise<MechanicSnapshot | null>;
  abstract findCustomer(id: string): Promise<RegisteredCustomer | null>;
  abstract vehicleExists(id: string): Promise<boolean>;
}
