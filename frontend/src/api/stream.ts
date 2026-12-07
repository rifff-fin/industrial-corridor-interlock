import { api } from './client';
import type { AuditEntry, JunctionView } from './types';

export type LinkState = 'connecting' | 'live' | 'reconnecting' | 'down';

export interface StreamHandlers {
  /** `fresh` is true for the first snapshot after every (re)connect: it is the full current state. */
  onSnapshot(view: JunctionView, fresh: boolean): void;
  onAudit(entries: AuditEntry[]): void;
  onLink(state: LinkState): void;
}

const MAX_BACKOFF_MS = 15_000;

/**
 * Subscribes to one junction's SSE stream. While the connection is merely interrupted the browser
 * retries on its own (the server asks for 3s). If the browser gives up, e.g. a proxy answered 502
 * while a free-tier backend was waking up, we reopen it ourselves with backoff.
 */
export function openStream(junctionId: string, h: StreamHandlers): () => void {
  let source: EventSource | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let fresh = true;
  let closed = false;

  const connect = () => {
    h.onLink(attempts === 0 ? 'connecting' : 'reconnecting');
    source = new EventSource(api.streamUrl(junctionId));
    fresh = true;

    source.onopen = () => {
      attempts = 0;
      fresh = true;
      h.onLink('live');
    };

    source.addEventListener('snapshot', (e) => {
      const view = JSON.parse((e as MessageEvent<string>).data) as JunctionView;
      h.onSnapshot(view, fresh);
      fresh = false;
    });

    source.addEventListener('audit', (e) => {
      h.onAudit(JSON.parse((e as MessageEvent<string>).data) as AuditEntry[]);
    });

    source.onerror = () => {
      if (closed || !source) return;
      if (source.readyState === EventSource.CLOSED) {
        // the browser will not retry this one
        source.close();
        attempts += 1;
        h.onLink('down');
        const wait = Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** Math.min(attempts, 4));
        retry = setTimeout(connect, wait);
      } else {
        h.onLink('reconnecting');
      }
    };
  };

  connect();

  return () => {
    closed = true;
    clearTimeout(retry);
    source?.close();
  };
}
