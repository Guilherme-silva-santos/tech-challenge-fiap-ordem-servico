import { Injectable } from '@nestjs/common';
import {
  CatalogGateway,
  type CatalogItem,
} from '../../application/ports/catalog.gateway';
import type { ServiceOrderItemType } from '../../domain/service-order-item';
import { isRecordId } from './record-id';
import {
  type ResponseParser,
  WorkshopApiClient,
  type WorkshopResource,
} from './workshop-api.client';
import {
  readInteger,
  readMoney,
  readObject,
  readString,
} from './workshop-response';

type CatalogSource = {
  resource: WorkshopResource;
  parse: ResponseParser<CatalogItem>;
};

const SOURCES: Record<ServiceOrderItemType, CatalogSource> = {
  SERVICE: { resource: 'servico', parse: parseService },
  PART: { resource: 'pecas', parse: stockedItemParser('pecaId') },
  SUPPLY: { resource: 'insumos', parse: stockedItemParser('insumoId') },
};

@Injectable()
export class WorkshopCatalogGateway extends CatalogGateway {
  constructor(private readonly api: WorkshopApiClient) {
    super();
  }

  async findItem(
    type: ServiceOrderItemType,
    id: number,
  ): Promise<CatalogItem | null> {
    if (!isRecordId(id)) return null;
    const { resource, parse } = SOURCES[type];
    return this.api.find(resource, id, parse);
  }
}

function parseService(body: unknown): CatalogItem {
  const service = readObject(body);
  return {
    id: readInteger(service, 'servicoId'),
    name: readString(service, 'descricao'),
    unitPrice: readMoney(service, 'valor'),
    availableStock: null,
  };
}

function stockedItemParser(idField: string): ResponseParser<CatalogItem> {
  return (body) => {
    const item = readObject(body);
    return {
      id: readInteger(item, idField),
      name: readString(item, 'nome'),
      unitPrice: readMoney(item, 'valorUn'),
      availableStock: readInteger(item, 'qtdEstoque'),
    };
  };
}
