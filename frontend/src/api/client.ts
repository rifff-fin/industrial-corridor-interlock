import type {
  ControllerInjection,
  DeviceView,
  Health,
  HistoryFilter,
  HistoryPage,
  InjectionResult,
  JunctionView,
  NewJunction,
  OperatorCommand,
  Outcome,
  TelemetryEvent,
} from './types';

export const API_BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');

/** True in `npm run dev` without VITE_API_URL: Vite forwards /api to the local backend (see vite.config.ts). */
export const usesDevProxy = import.meta.env.DEV && !API_BASE;

/** Where the API lives, for messages ("cannot reach ..."). Through the dev proxy that is the backend, not this page. */
export const apiLabel = API_BASE || (usesDevProxy ? 'http://localhost:8080' : typeof location === 'undefined' ? '' : location.origin);

const REQUEST_TIMEOUT_MS = 20_000;

/**
 * Anything that is not a 2xx. `status` 0 means the request never got an HTTP answer
 * (backend down, DNS, CORS, timeout). `outcome` is set when the engine itself refused
 * the input (409/422 with the junction attached), as opposed to a validation error.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: { path: string; message: string }[] = [],
    readonly outcome?: Outcome,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  get offline(): boolean {
    return this.status === 0 || this.status === 502 || this.status === 503 || this.status === 504;
  }
}

export interface RawResponse<T = unknown> {
  status: number;
  body: T;
  ms: number;
}

/** Fire a request and hand back status + body without throwing on 4xx/5xx (the stress test wants both). */
export async function raw<T = unknown>(method: string, path: string, body?: unknown): Promise<RawResponse<T>> {
  const started = performance.now();
  let res: Response;
  try {
    res = await fetch(API_BASE + path, {
      method,
      headers: body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err instanceof DOMException && err.name === 'TimeoutError';
    throw new ApiError(
      0,
      timedOut ? 'TIMEOUT' : 'NETWORK',
      timedOut ? `No answer from the API after ${REQUEST_TIMEOUT_MS / 1000}s` : `Cannot reach the API at ${apiLabel}`,
    );
  }
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: { code: 'BAD_RESPONSE', message: `Unexpected ${res.status} response from the API` } };
    }
  }
  return { status: res.status, body: parsed as T, ms: Math.round(performance.now() - started) };
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await raw<unknown>(method, path, body);
  if (res.status >= 200 && res.status < 300) return res.body as T;
  throw toError(res.status, res.body);
}

export function toError(status: number, body: unknown): ApiError {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.status === 'string' && typeof b.code === 'string') {
    // the engine's own refusal: { status: 'REJECTED', code, message, junction }
    return new ApiError(status, b.code, String(b.message ?? b.code), [], b as unknown as Outcome);
  }
  const e = (b.error ?? {}) as { code?: string; message?: string; details?: { path: string; message: string }[] };
  if (!e.code && status >= 502 && status <= 504) {
    // a proxy or the hosting platform answered, not the API itself
    return new ApiError(status, 'BACKEND_UNAVAILABLE', `The backend is down or still starting (HTTP ${status} from ${apiLabel})`);
  }
  return new ApiError(status, e.code ?? `HTTP_${status}`, e.message ?? `Request failed with ${status}`, e.details ?? []);
}

const enc = encodeURIComponent;

export const api = {
  health: () => call<Health>('GET', '/api/health'),
  listJunctions: () => call<{ junctions: JunctionView[] }>('GET', '/api/junctions'),
  getJunction: (id: string) => call<JunctionView>('GET', `/api/junctions/${enc(id)}`),
  createJunction: (body: NewJunction) => call<JunctionView>('POST', '/api/junctions', body),
  sendTelemetry: (event: TelemetryEvent) => call<Outcome>('POST', '/api/telemetry/events', event),
  sendCommand: (id: string, command: OperatorCommand) => call<Outcome>('POST', `/api/junctions/${enc(id)}/commands`, command),
  history(id: string, filter: HistoryFilter, opts: { limit?: number; beforeId?: number } = {}) {
    const q = new URLSearchParams();
    if (filter.type) q.set('type', filter.type);
    if (filter.direction) q.set('direction', filter.direction);
    if (filter.mode) q.set('mode', filter.mode);
    q.set('limit', String(opts.limit ?? 50));
    if (opts.beforeId !== undefined) q.set('before_id', String(opts.beforeId));
    return call<HistoryPage>('GET', `/api/junctions/${enc(id)}/history?${q}`);
  },
  controllerStatus: (id: string) => call<DeviceView>('GET', `/api/controller/${enc(id)}`),
  injectController: (body: ControllerInjection) => call<InjectionResult>('POST', '/api/controller/ack', body),
  configureController: (id: string, patch: { auto_ack?: boolean; latency_ms?: number }) =>
    call<DeviceView>('PATCH', `/api/controller/${enc(id)}`, patch),
  streamUrl: (id: string) => `${API_BASE}/api/junctions/${enc(id)}/stream`,
};
