import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  DomainException,
  type DomainExceptionKind,
} from '../domain/domain.exception';

const STATUS_BY_KIND: Record<DomainExceptionKind, HttpStatus> = {
  NOT_FOUND: HttpStatus.NOT_FOUND,
  INVALID_INPUT: HttpStatus.BAD_REQUEST,
  CONFLICT: HttpStatus.CONFLICT,
  FORBIDDEN: HttpStatus.FORBIDDEN,
  UNAUTHORIZED: HttpStatus.UNAUTHORIZED,
  UNAVAILABLE: HttpStatus.SERVICE_UNAVAILABLE,
};

@Catch(DomainException)
export class DomainExceptionFilter implements ExceptionFilter<DomainException> {
  catch(exception: DomainException, host: ArgumentsHost): void {
    const statusCode = STATUS_BY_KIND[exception.kind];
    host.switchToHttp().getResponse<Response>().status(statusCode).json({
      statusCode,
      error: exception.name,
      message: exception.message,
    });
  }
}
