// Expected, client-facing failures (bad input, unknown junction, ...).
export class DomainError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
  }
}

// A safety rule was about to be broken. Always a bug; the junction is forced to FAIL_SAFE.
export class InvariantViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvariantViolation';
  }
}
