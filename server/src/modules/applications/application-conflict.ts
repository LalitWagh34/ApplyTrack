export class ApplicationConflictError extends Error {
  readonly statusCode = 409;
  readonly code = 'APPLICATION_CONFLICT';
  constructor() {
    super('This application changed while you were editing it. Review the latest card before saving again.');
    this.name = 'ApplicationConflictError';
  }
}

export class ApplicationActionError extends Error {
  constructor(message: string, readonly statusCode = 409) {
    super(message);
    this.name = 'ApplicationActionError';
  }
}
