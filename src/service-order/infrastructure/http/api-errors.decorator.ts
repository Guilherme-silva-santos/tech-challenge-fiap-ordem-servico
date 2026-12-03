import { applyDecorators, type HttpStatus } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { ErrorResponse } from '../../../shared/http/error.response';

const DESCRIPTIONS = {
  400: 'Requisição inválida ou regra de negócio violada',
  401: 'Token ausente, inválido ou expirado',
  403: 'Sem permissão',
  404: 'Registro não encontrado',
  409: 'A OS foi alterada por outra operação',
  503: 'Cadastro da oficina indisponível',
} satisfies Partial<Record<HttpStatus, string>>;

export const ApiErrors = (...statuses: (keyof typeof DESCRIPTIONS)[]) =>
  applyDecorators(
    ...statuses.map((status) =>
      ApiResponse({
        status,
        description: DESCRIPTIONS[status],
        type: ErrorResponse,
      }),
    ),
  );
