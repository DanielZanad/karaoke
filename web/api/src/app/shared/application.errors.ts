/**
 * Transport-neutral error categories. HTTP and Socket.IO adapters map these to
 * status codes / acknowledgement errors; use cases never reference transports.
 */
export abstract class ApplicationError extends Error {
  abstract readonly kind:
    | 'validation'
    | 'unauthenticated'
    | 'forbidden'
    | 'not-found'
    | 'conflict'
    | 'unavailable';
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends ApplicationError {
  readonly kind = 'validation';
  constructor(message: string, code = 'VALIDATION_FAILED') {
    super(message, code);
  }
}

export class UnauthenticatedError extends ApplicationError {
  readonly kind = 'unauthenticated';
  constructor(
    message = 'Authentication is required',
    code = 'UNAUTHENTICATED',
  ) {
    super(message, code);
  }
}

export class ForbiddenError extends ApplicationError {
  readonly kind = 'forbidden';
  constructor(message: string, code = 'FORBIDDEN') {
    super(message, code);
  }
}

export class NotFoundError extends ApplicationError {
  readonly kind = 'not-found';
  constructor(message: string, code = 'NOT_FOUND') {
    super(message, code);
  }
}

export class ConflictError extends ApplicationError {
  readonly kind = 'conflict';
  constructor(message: string, code = 'CONFLICT') {
    super(message, code);
  }
}

/** A dependency (provider, queue, storage) is temporarily unavailable. */
export class UnavailableError extends ApplicationError {
  readonly kind = 'unavailable';
  constructor(message: string, code = 'DEPENDENCY_UNAVAILABLE') {
    super(message, code);
  }
}
