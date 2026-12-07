import { api } from './client';
import type { AuditEntry, JunctionView } from './types';

export type LinkState = 'connecting' | 'live' | 'reconnecting' | 'down';

export interface StreamHandlers {
  /** `fresh` is true for the first snapshot after every (re)connect: it is the full current state. */
  onSnapshot(view: JunctionView, fresh: boolean): void;
  onAudit(entries: AuditEntry[]): void;
  /** The server's keep-alive; carries its clock, and proves the state on screen is still current. */
  onPing(serverTime: string): void;
  onLink(state: LinkState): void;
}

const MAX_BACKOFF_MS = 15_000;
/** The server pings every 15 s; this much silence means the connection is dead even if it looks open. */
export const SILENCE_LIMIT_MS = 35_000;
const WATCHDOG_EVERY_MS = 5_000;

/**
 * Subscribes to one junction's SSE stream. While the connection is merely interrupted the browser
 * retries on its own (the server asks for 3s). If the browser gives up, e.g. a proxy answered 502
 * while a free-tier backend was waking up, we reopen it ourselves with backoff. A watchdog also
 * reopens a stream that has gone silent, which happens when a proxy keeps the browser's side of a
 * connection open after the backend behind it died.
 */
export function openStream(junctionId: string, h: StreamHandlers): () => void {
  let source: EventSource | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let fresh = true;
  let closed = false;
  let lastHeard = Date.now();

  const heard = () => {
    lastHeard = Date.now();
  };

  const reopenLater = () => {
    source?.close();
    attempts += 1;
    h.onLink('down');
    const wait = Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** Math.min(attempts, 4));
    clearTimeout(retry);
    retry = setTimeout(connect, wait);
  };

  function connect() {
    if (closed) return;
    h.onLink(attempts === 0 ? 'connecting' : 'reconnecting');
    source = new EventSource(api.streamUrl(junctionId));
    fresh = true;
    heard();

    source.onopen = () => {
      attempts = 0;
      fresh = true;
      heard();
      h.onLink('live');
    };

    source.addEventListener('snapshot', (e) => {
      heard();
      const view = JSON.parse((e as MessageEvent<string>).data) as JunctionView;
      h.onSnapshot(view, fresh);
      fresh = false;
    });

    source.addEventListener('audit', (e) => {
      heard();
      h.onAudit(JSON.parse((e as MessageEvent<string>).data) as AuditEntry[]);
    });

    source.addEventListener('ping', (e) => {
      heard();
      const data = JSON.parse((e as MessageEvent<string>).data) as { server_time?: string };
      if (data.server_time) h.onPing(data.server_time);
    });

    source.onerror = () => {
      if (closed || !source) return;
      if (source.readyState === EventSource.CLOSED) reopenLater(); // the browser will not retry this one
      else h.onLink('reconnecting');
    };
  }

  const watchdog = setInterval(() => {
    if (!closed && source && source.readyState !== EventSource.CLOSED && Date.now() - lastHeard > SILENCE_LIMIT_MS) {
      reopenLater();
    }
  }, WATCHDOG_EVERY_MS);

  connect();

  return () => {
    closed = true;
    clearTimeout(retry);
    clearInterval(watchdog);
    source?.close();
  };
}
