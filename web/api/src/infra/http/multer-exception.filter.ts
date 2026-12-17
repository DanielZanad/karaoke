import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import multer from 'multer';

@Catch(multer.MulterError)
export class MulterExceptionFilter implements ExceptionFilter<multer.MulterError> {
  catch(exception: multer.MulterError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const request = host.switchToHttp().getRequest<Request>();
    const status = exception.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    response.status(status).json({
      statusCode: status,
      error: status === 413 ? 'Payload Too Large' : 'Bad Request',
      message:
        exception.code === 'LIMIT_FILE_SIZE'
          ? 'Audio upload exceeds the configured size limit'
          : exception.message,
      path: request.url,
    });
  }
}
