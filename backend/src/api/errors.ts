import type { ErrorRequestHandler, RequestHandler } from 'express';
import { z } from 'zod';
import { DomainError, type Outcome } from '../domain/index.js';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

const UNPROCESSABLE = new Set([
  'INVALID_CONFIG',
  'INVALID_DIRECTION',
  'INVALID_DURATION',
  'INVALID_DELAY',
  'INVALID_LATENCY',
]);

function statusForCode(code: string): number {
  if (code === 'JUNCTION_NOT_FOUND') return 404;
  if (UNPROCESSABLE.has(code)) return 422;
  if (code === 'JUNCTION_STOPPED') return 503;
  return 409; // the request was understood but conflicts with the junction's current state
}

export function outcomeStatus(outcome: Outcome): number {
  if (outcome.status === 'APPLIED') return 202;
  if (outcome.status === 'IGNORED') return 200;
  return statusForCode(outcome.code);
}

const UNAVAILABLE = new Set([
  'ECONNREFUSED',
  'ECONNRESET', // a pooled connection dropped by the server or a NAT while idle
  'EPIPE',
  'ETIMEDOUT',
  'ENOTFOUND',
  'PROTOCOL_CONNECTION_LOST',
  'ER_CON_COUNT_ERROR',
]);

export const notFound: RequestHandler = (req, _res, next) => {
  next(new HttpError(404, 'ROUTE_NOT_FOUND', `no route for ${req.method} ${req.path}`));
};

export function errorHandler(log: (err: unknown) => void): ErrorRequestHandler {
  return (err, _req, res, _next) => {
    if (err instanceof z.ZodError) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'request does not match the expected shape',
          details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      });
      return;
    }
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
      return;
    }
    if (err instanceof DomainError) {
      res.status(statusForCode(err.code)).json({ error: { code: err.code, message: err.message } });
      return;
    }
    if ((err as { type?: string }).type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'MALFORMED_JSON', message: 'body is not valid JSON' } });
      return;
    }
    if ((err as { type?: string }).type === 'entity.too.large') {
      res.status(413).json({ error: { code: 'BODY_TOO_LARGE', message: 'request body too large' } });
      return;
    }
    if (UNAVAILABLE.has((err as { code?: string }).code ?? '')) {
      log(err);
      res.status(503).json({ error: { code: 'STORE_UNAVAILABLE', message: 'database is not reachable, try again' } });
      return;
    }
    log(err);
    res.status(500).json({ error: { code: 'INTERNAL', message: 'unexpected server error' } });
  };
}
