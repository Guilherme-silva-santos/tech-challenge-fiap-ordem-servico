import { Injectable } from '@nestjs/common';
import Ajv, { type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { EVENT_CONTRACTS } from './event-contracts';

export class ContractViolationError extends Error {}

@Injectable()
export class ContractValidator {
  private readonly validators = new Map<string, ValidateFunction>();

  constructor() {
    const ajv = new Ajv({ allErrors: true, strict: true });
    addFormats(ajv);
    for (const { type, version, schema } of EVENT_CONTRACTS) {
      this.validators.set(`${type}@${version}`, ajv.compile(schema));
    }
  }

  assertValid(type: string, version: number, payload: unknown): void {
    const validate = this.validators.get(`${type}@${version}`);
    if (!validate) {
      throw new ContractViolationError(
        `contrato desconhecido: ${type} v${version}`,
      );
    }
    if (!validate(payload)) {
      const details = (validate.errors ?? [])
        .map(({ instancePath, message }) => `${instancePath || '/'} ${message}`)
        .join('; ');
      throw new ContractViolationError(
        `payload de ${type} v${version} inválido: ${details}`,
      );
    }
  }
}
