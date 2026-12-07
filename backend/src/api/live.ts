import type { Request, Response } from 'express';

export const HEARTBEAT_MS = 15_000;

// Server-Sent Events, one channel per junction. Plain HTTP, so it survives proxies and needs no extra library.
export class LiveHub {
  readonly #channels = new Map<string, Set<Response>>();
  readonly #heartbeat: ReturnType<typeof setInterval>;

  constructor(heartbeatMs = HEARTBEAT_MS) {
    // A real event rather than an SSE comment: browsers hide comments from the page, and the console
    // needs to see that the stream is alive to notice a connection that died without closing.
    this.#heartbeat = setInterval(() => {
      const data = { server_time: new Date().toISOString() };
      for (const clients of this.#channels.values()) {
        for (const res of clients) write(res, 'ping', data);
      }
    }, heartbeatMs);
    this.#heartbeat.unref();
  }

  open(channel: string, req: Request, res: Response, initial: { event: string; data: unknown }[]): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    for (const m of initial) write(res, m.event, m.data);

    let clients = this.#channels.get(channel);
    if (!clients) {
      clients = new Set();
      this.#channels.set(channel, clients);
    }
    clients.add(res);
    req.on('close', () => {
      clients.delete(res);
      if (clients.size === 0) this.#channels.delete(channel);
    });
  }

  publish(channel: string, event: string, data: unknown): void {
    const clients = this.#channels.get(channel);
    if (!clients) return;
    for (const res of clients) write(res, event, data);
  }

  clientCount(): number {
    let n = 0;
    for (const clients of this.#channels.values()) n += clients.size;
    return n;
  }

  close(): void {
    clearInterval(this.#heartbeat);
    for (const clients of this.#channels.values()) {
      for (const res of clients) res.end();
    }
    this.#channels.clear();
  }
}

function write(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
