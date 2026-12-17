import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApplicationError } from '../../app/shared/application.errors.js';

const STATUS: Record<ApplicationError['kind'], HttpStatus> = {
  validation: HttpStatus.BAD_REQUEST,
  unauthenticated: HttpStatus.UNAUTHORIZED,
  forbidden: HttpStatus.FORBIDDEN,
  'not-found': HttpStatus.NOT_FOUND,
  conflict: HttpStatus.CONFLICT,
  unavailable: HttpStatus.SERVICE_UNAVAILABLE,
};

/** Maps transport-neutral application errors to structured HTTP responses. */
@Catch(ApplicationError)
export class ApplicationErrorFilter implements ExceptionFilter {
  catch(error: ApplicationError, host: ArgumentsHost): void {
    const statusCode = STATUS[error.kind];
    const response = host.switchToHttp().getResponse<Response>();
    if (statusCode === HttpStatus.UNAUTHORIZED)
      response.setHeader('WWW-Authenticate', 'Bearer');
    response.status(statusCode).json({
      statusCode,
      errorCode: error.code,
      message: error.message,
    });
  }
}
