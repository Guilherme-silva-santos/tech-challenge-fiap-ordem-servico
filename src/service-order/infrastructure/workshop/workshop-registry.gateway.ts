import { Injectable } from '@nestjs/common';
import {
  RegistryGateway,
  type RegisteredCustomer,
} from '../../application/ports/registry.gateway';
import type {
  MechanicSnapshot,
  VehicleSnapshot,
} from '../../domain/service-order.entity';
import { isRecordId } from './record-id';
import { WorkshopApiClient } from './workshop-api.client';
import {
  type JsonObject,
  readInteger,
  readObject,
  readObjects,
  readString,
} from './workshop-response';

@Injectable()
export class WorkshopRegistryGateway extends RegistryGateway {
  constructor(private readonly api: WorkshopApiClient) {
    super();
  }

  async findMechanic(id: number): Promise<MechanicSnapshot | null> {
    if (!isRecordId(id)) return null;
    return this.api.find('usuarios', id, parseMechanic);
  }

  findCustomer(id: string): Promise<RegisteredCustomer | null> {
    return this.api.find('clientes', id, parseCustomer);
  }

  async vehicleExists(id: string): Promise<boolean> {
    return (await this.api.find('veiculos', id, parseVehicle)) !== null;
  }
}

function parseMechanic(body: unknown): MechanicSnapshot {
  const user = readObject(body);
  return { id: readInteger(user, 'idUsuario'), name: readString(user, 'nome') };
}

function parseCustomer(body: unknown): RegisteredCustomer {
  const customer = readObject(body);
  return {
    id: readString(customer, 'clienteId'),
    name: readString(customer, 'nome'),
    document: readString(customer, 'numDocumento'),
    vehicles: readObjects(customer, 'veiculos')
      .filter((vehicle) => !vehicle.deletadoEm)
      .map(toVehicle),
  };
}

function parseVehicle(body: unknown): VehicleSnapshot {
  return toVehicle(readObject(body));
}

function toVehicle(vehicle: JsonObject): VehicleSnapshot {
  return {
    id: readString(vehicle, 'veiculoId'),
    plate: readString(vehicle, 'placa'),
    brand: readString(vehicle, 'marca'),
    model: readString(vehicle, 'modelo'),
  };
}
