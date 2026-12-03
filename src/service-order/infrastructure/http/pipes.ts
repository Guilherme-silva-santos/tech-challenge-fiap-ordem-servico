import { BadRequestException, type PipeTransform } from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { ServiceOrderStatus } from '../../domain/service-order-status';
import { fromPublicStatus, PUBLIC_STATUSES } from './public-status';

export const MAX_ID = 2_147_483_647;

export class ParseCatalogIdPipe implements PipeTransform<string, number> {
  transform(value: string): number {
    const id = Number(value);
    if (!/^\d+$/.test(value) || id < 1 || id > MAX_ID) {
      throw new BadRequestException(
        `O id deve ser um número inteiro entre 1 e ${MAX_ID}`,
      );
    }
    return id;
  }
}

export class ParseOrderIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!isUUID(value, 'all')) {
      throw new BadRequestException('O id da OS deve ser um UUID');
    }
    return value;
  }
}

export class ParseStatusFilterPipe implements PipeTransform<
  unknown,
  ServiceOrderStatus | undefined
> {
  transform(value: unknown): ServiceOrderStatus | undefined {
    if (value === undefined || value === '') return undefined;
    const status = fromPublicStatus(value);
    if (!status) {
      throw new BadRequestException(
        `O status deve ser um destes: ${PUBLIC_STATUSES.join(', ')}`,
      );
    }
    return status;
  }
}

export class ParseCustomerFilterPipe implements PipeTransform<
  unknown,
  string | undefined
> {
  transform(value: unknown): string | undefined {
    if (value === undefined || value === '') return undefined;
    if (!isUUID(value, 'all')) {
      throw new BadRequestException('O clienteId deve ser um UUID');
    }
    return value as string;
  }
}

export class ParseDocumentPipe implements PipeTransform<unknown, string> {
  transform(value: unknown): string {
    if (typeof value !== 'string' || !value.trim()) {
      throw new BadRequestException("Query 'numDocumento' é obrigatória");
    }
    return value;
  }
}
