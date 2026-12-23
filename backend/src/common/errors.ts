import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import type { AppRequest } from './request';

/** Business error with a stable machine-readable code the frontend translates. */
export class AppError extends HttpException {
  constructor(status: HttpStatus, readonly code: string, message: string) {
    super({ code, message }, status);
  }
}

export const forbidden = (code = 'FORBIDDEN', message = 'You do not have permission to do this') =>
  new AppError(HttpStatus.FORBIDDEN, code, message);
export const notFound = () => new AppError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Record not found');
export const conflict = (code: string, message: string) => new AppError(HttpStatus.CONFLICT, code, message);
export const badRequest = (code: string, message: string) => new AppError(HttpStatus.BAD_REQUEST, code, message);
export const unauthorized = (code = 'UNAUTHORIZED', message = 'Authentication required') =>
  new AppError(HttpStatus.UNAUTHORIZED, code, message);

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(error: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<AppRequest>();
    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = 'Unexpected error';
    let details: string[] | undefined;

    if (error instanceof AppError) {
      [status, code, message] = [error.getStatus(), error.code, error.message];
    } else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      [status, code, message] = [409, 'DUPLICATE', 'A record with the same value already exists'];
    } else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
      [status, code, message] = [409, 'INVALID_REFERENCE', 'A referenced record is missing or in use'];
    } else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      [status, code, message] = [404, 'NOT_FOUND', 'Record not found'];
    } else if (error instanceof HttpException) {
      status = error.getStatus();
      const body = error.getResponse();
      const raw = typeof body === 'object' && 'message' in body ? body.message : error.message;
      if (Array.isArray(raw)) {
        [code, message, details] = ['VALIDATION_FAILED', 'Invalid request', raw.map(String)];
      } else {
        code = status === 429 ? 'RATE_LIMITED' : 'REQUEST_FAILED';
        message = String(raw);
      }
    } else {
      this.logger.error(error instanceof Error ? error.stack : String(error));
    }
    http.getResponse<Response>().status(status).json({ statusCode: status, code, message, details, requestId: request.id });
  }
}
