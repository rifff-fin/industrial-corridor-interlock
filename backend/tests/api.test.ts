import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app.js';
import {
  ControllerStatusResponse,
  ErrorResponse,
  HealthResponse,
  HistoryResponse,
  InjectionResponse,
  JunctionResponse,
  OutcomeResponse,
} from '../src/api/openapi.js';
import { MemoryStore, type Commit } from '../src/engine/index.js';
import { createRuntime, type Runtime } from '../src/runtime.js';

let rt: Runtime;
let app: ReturnType<typeof createApp>;
let eventNo = 0;

async function setup(store = new MemoryStore()) {
  rt = createRuntime({ store, storeKind: 'memory', plcLatencyMs: 10, log: () => undefined });
  app = createApp(rt, { log: () => undefined });
  await rt.engine.createJunction({ id: 'junction-a', name: 'Junction A' });
}

beforeEach(async () => {
  await setup();
});

afterEach(() => {
  rt.stop();
});

function telemetry(overrides: Record<string, unknown> = {}) {
  eventNo += 1;
  return {
    event_id: `evt-${eventNo}`,
    event_type: 'VEHICLE_ARRIVED',
    junction_id: 'junction-a',
    vehicle_id: `veh-${eventNo}`,
    vehicle_type: 'FORKLIFT',
    direction: 'NORTH',
    sequence_no: 1,
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

async function waitFor<T>(read: () => Promise<T> | T, ok: (v: T) => boolean, timeoutMs = 4_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`condition not met within ${timeoutMs}ms, last value: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const junction = async (id = 'junction-a') => JunctionResponse.parse((await request(app).get(`/api/junctions/${id}`)).body);

describe('junctions', () => {
  it('creates, lists and fetches a junction', async () => {
    const created = await request(app).post('/api/junctions').send({ id: 'junction-b', name: 'Junction B', min_green_ms: 6000 });
    expect(created.status).toBe(201);
    expect(created.headers.location).toBe('/api/junctions/junction-b');
    const body = JunctionResponse.parse(created.body);
    expect(body).toMatchObject({ id: 'junction-b', mode: 'AUTOMATIC', desired_state: 'ALL_RED' });
    expect(body.timings.min_green_ms).toBe(6000);

    const list = await request(app).get('/api/junctions');
    expect(list.body.junctions.map((j: { id: string }) => j.id)).toEqual(['junction-a', 'junction-b']);
    expect((await junction('junction-b')).name).toBe('Junction B');
  });

  it('supports a T-junction', async () => {
    const res = await request(app).post('/api/junctions').send({ id: 'junction-c', directions: ['NORTH', 'SOUTH', 'EAST'] });
    expect(res.status).toBe(201);
    expect(Object.keys(res.body.desired_signals)).toEqual(['NORTH', 'SOUTH', 'EAST']);
  });

  it.each([
    [{ id: 'Junction B' }, 400, 'VALIDATION_FAILED'],
    [{ id: 'junction-b', directions: ['NORTH', 'SOUTH'] }, 422, 'INVALID_CONFIG'],
    [{ id: 'junction-b', min_green_ms: 100 }, 422, 'INVALID_CONFIG'],
    [{ id: 'junction-a' }, 409, 'JUNCTION_EXISTS'],
  ])('rejects %j with %i', async (payload, status, code) => {
    const res = await request(app).post('/api/junctions').send(payload);
    expect(res.status).toBe(status);
    expect(ErrorResponse.parse(res.body).error.code).toBe(code);
  });

  it('returns 404 for an unknown junction', async () => {
    const res = await request(app).get('/api/junctions/junction-z');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('JUNCTION_NOT_FOUND');
  });

  it('settles into a confirmed ALL_RED from the simulated controller', async () => {
    const j = await waitFor(junction, (j) => j.actual_state === 'ALL_RED');
    expect(j.in_sync).toBe(true);
    expect(j.controller.status).toBe('ONLINE');
  });
});

describe('telemetry ingestion', () => {
  it('queues an arrival and returns the junction', async () => {
    const res = await request(app).post('/api/telemetry/events').send(telemetry());
    expect(res.status).toBe(202);
    const body = OutcomeResponse.parse(res.body);
    expect(body).toMatchObject({ status: 'APPLIED', code: 'QUEUED' });
    expect(body.junction?.queues.NORTH).toBe(1);
  });

  it('accepts epoch-millisecond timestamps too', async () => {
    const res = await request(app).post('/api/telemetry/events').send(telemetry({ timestamp: Date.now() }));
    expect(res.status).toBe(202);
  });

  it('is idempotent by event_id', async () => {
    const event = telemetry();
    await request(app).post('/api/telemetry/events').send(event).expect(202);
    const replay = await request(app).post('/api/telemetry/events').send(event);
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ status: 'IGNORED', code: 'DUPLICATE_EVENT' });
    expect(replay.body.junction.queues.NORTH).toBe(1);
  });

  it('handles a clearance that overtakes its arrival', async () => {
    const cleared = telemetry({ event_type: 'VEHICLE_CLEARED', vehicle_id: 'agv-3', sequence_no: 2 });
    const arrived = telemetry({ event_type: 'VEHICLE_ARRIVED', vehicle_id: 'agv-3', sequence_no: 1 });
    expect((await request(app).post('/api/telemetry/events').send(cleared)).body.code).toBe('CLEARED_UNMATCHED');
    const late = await request(app).post('/api/telemetry/events').send(arrived);
    expect(late.status).toBe(200);
    expect(late.body.code).toBe('STALE_SEQUENCE');
    expect(late.body.junction.queues.NORTH).toBe(0);
  });

  it.each([
    ['missing event_id', { event_id: undefined }, 'event_id'],
    ['unknown vehicle type', { vehicle_type: 'BICYCLE' }, 'vehicle_type'],
    ['negative sequence', { sequence_no: -1 }, 'sequence_no'],
    ['fractional sequence', { sequence_no: 1.5 }, 'sequence_no'],
    ['bad timestamp', { timestamp: 'yesterday' }, 'timestamp'],
    ['bad direction', { direction: 'UP' }, 'direction'],
    ['unknown event type', { event_type: 'VEHICLE_PARKED' }, 'event_type'],
    ['extra field', { desired_state: 'GREEN(NS)' }, ''],
  ])('rejects a malformed payload (%s)', async (_name, patch, path) => {
    const res = await request(app).post('/api/telemetry/events').send(telemetry(patch));
    expect(res.status).toBe(400);
    const body = ErrorResponse.parse(res.body);
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(body.error.details?.some((d) => d.path === path)).toBe(true);
  });

  it('rejects a body that is not JSON', async () => {
    const res = await request(app).post('/api/telemetry/events').set('Content-Type', 'application/json').send('{"event_id":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('MALFORMED_JSON');
  });

  it('returns 404 for an unknown junction and 422 for a missing approach', async () => {
    expect((await request(app).post('/api/telemetry/events').send(telemetry({ junction_id: 'junction-z' }))).status).toBe(404);

    await rt.engine.createJunction({ id: 'junction-t', directions: ['NORTH', 'SOUTH', 'EAST'] });
    const res = await request(app).post('/api/telemetry/events').send(telemetry({ junction_id: 'junction-t', direction: 'WEST' }));
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('INVALID_DIRECTION');
  });

  // ECONNRESET: a pooled connection that the server or a NAT dropped while it sat idle
  it.each(['ECONNREFUSED', 'ECONNRESET'])('answers 503 when the database is unreachable (%s)', async (code) => {
    rt.stop();
    class DownStore extends MemoryStore {
      down = false;
      override async commit(c: Commit): Promise<void> {
        if (this.down) throw Object.assign(new Error(`database ${code}`), { code });
        return super.commit(c);
      }
    }
    const store = new DownStore();
    await setup(store);
    store.down = true;
    const event = telemetry();
    const res = await request(app).post('/api/telemetry/events').send(event);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('STORE_UNAVAILABLE');

    // nothing was applied, so the sender's retry with the same event_id goes through
    store.down = false;
    const retry = await request(app).post('/api/telemetry/events').send(event);
    expect(retry.status).toBe(202);
    expect(retry.body.junction.queues.NORTH).toBe(1);
  });
});

describe('operator commands', () => {
  const command = (body: Record<string, unknown>) => request(app).post('/api/junctions/junction-a/commands').send(body);

  it('accepts a manual green request and reports MANUAL mode', async () => {
    const res = await command({ command: 'MANUAL_GREEN_REQUEST', operator_id: 'op-1', direction: 'EAST', duration_seconds: 30 });
    expect(res.status).toBe(202);
    const body = OutcomeResponse.parse(res.body);
    expect(body.code).toBe('MANUAL_ACCEPTED');
    expect(body.junction?.mode).toBe('MANUAL');
    expect(body.junction?.manual?.operator_id).toBe('op-1');
  });

  it('refuses a conflicting request from another operator with 409', async () => {
    await command({ command: 'MANUAL_GREEN_REQUEST', operator_id: 'op-1', direction: 'EAST' });
    const res = await command({ command: 'MANUAL_GREEN_REQUEST', operator_id: 'op-2', direction: 'NORTH' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ status: 'REJECTED', code: 'MANUAL_CONFLICT' });
  });

  it('releases the override on RETURN_TO_AUTOMATIC', async () => {
    await command({ command: 'MANUAL_GREEN_REQUEST', operator_id: 'op-1', direction: 'EAST' });
    const res = await command({ command: 'RETURN_TO_AUTOMATIC', operator_id: 'op-2' });
    expect(res.status).toBe(202);
    expect(res.body.junction.mode).toBe('AUTOMATIC');
    expect((await command({ command: 'RETURN_TO_AUTOMATIC', operator_id: 'op-2' })).status).toBe(200);
  });

  it.each([
    ['a raw signal write', { command: 'SET_SIGNALS', operator_id: 'op-1', signals: { NORTH: 'GREEN' } }],
    ['a smuggled state field', { command: 'MANUAL_GREEN_REQUEST', operator_id: 'op-1', direction: 'EAST', desired_state: 'GREEN(EW)' }],
    ['a missing operator', { command: 'RETURN_TO_AUTOMATIC' }],
    ['an absurd duration', { command: 'MANUAL_GREEN_REQUEST', operator_id: 'op-1', direction: 'EAST', duration_seconds: 2 }],
  ])('rejects %s', async (_name, body) => {
    const res = await command(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });
});

describe('controller simulation', () => {
  const ack = (body: Record<string, unknown>) => request(app).post('/api/controller/ack').send({ junction_id: 'junction-a', ...body });

  it('OFFLINE -> FAIL_SAFE, recovery refused until it is back, then recovers', async () => {
    await waitFor(junction, (j) => j.actual_state === 'ALL_RED');
    const off = await ack({ status: 'OFFLINE' });
    expect(off.status).toBe(202);
    InjectionResponse.parse(off.body);
    await waitFor(junction, (j) => j.mode === 'FAIL_SAFE');

    const early = await request(app).post('/api/junctions/junction-a/commands').send({ command: 'RETURN_TO_AUTOMATIC', operator_id: 'op-1' });
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('CONTROLLER_OFFLINE');

    await ack({ status: 'ACK' });
    await waitFor(junction, (j) => j.controller.status === 'ONLINE');
    const recover = await request(app).post('/api/junctions/junction-a/commands').send({ command: 'RETURN_TO_AUTOMATIC', operator_id: 'op-1' });
    expect(recover.status).toBe(202);
    const j = await waitFor(junction, (j) => j.mode === 'AUTOMATIC');
    expect(j.fault).toBeNull();
  });

  it('holds a NACK for the next command and shows it on the device', async () => {
    await waitFor(junction, (j) => j.controller.pending_command === null);
    const res = await ack({ status: 'NACK' });
    expect(res.body.delivery).toBe('NEXT_COMMAND');
    const device = ControllerStatusResponse.parse((await request(app).get('/api/controller/junction-a')).body);
    expect(device.scripted_response).toEqual({ status: 'NACK', delay_ms: 0 });
  });

  it('switches auto-ACK off and on', async () => {
    const res = await request(app).patch('/api/controller/junction-a').send({ auto_ack: false, latency_ms: 300 });
    expect(res.status).toBe(200);
    expect(ControllerStatusResponse.parse(res.body)).toMatchObject({ auto_ack: false, latency_ms: 300 });
  });

  it.each([
    [{ status: 'MAYBE' }, 400],
    [{ status: 'ACK', delay_ms: 999_999 }, 400],
    [{ status: 'ACK', junction_id: 'junction-z' }, 404],
  ])('rejects %j', async (body, status) => {
    expect((await ack(body)).status).toBe(status);
  });

  it('refuses a NACK from an offline controller', async () => {
    await ack({ status: 'OFFLINE' });
    const res = await ack({ status: 'NACK' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONTROLLER_OFFLINE');
  });
});

describe('history', () => {
  async function seed() {
    await request(app).post('/api/telemetry/events').send(telemetry({ direction: 'NORTH' }));
    await request(app).post('/api/telemetry/events').send(telemetry({ direction: 'EAST', vehicle_type: 'EMERGENCY' }));
    await request(app).post('/api/junctions/junction-a/commands').send({ command: 'MANUAL_GREEN_REQUEST', operator_id: 'op-1', direction: 'NORTH' });
  }

  it('returns the audit log newest first', async () => {
    await seed();
    const res = await request(app).get('/api/junctions/junction-a/history');
    const body = HistoryResponse.parse(res.body);
    const ids = body.records.map((r) => r.id!);
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
    expect(body.records.at(-1)?.type).toBe('JUNCTION_CREATED');
    // the manual request arrived during the emergency, so it is on record as refused
    const refused = body.records.find((r) => r.type === 'COMMAND_REJECTED');
    expect(refused?.data).toMatchObject({ code: 'EMERGENCY_ACTIVE' });
  });

  it('filters by type, direction and mode', async () => {
    await seed();
    const byType = HistoryResponse.parse((await request(app).get('/api/junctions/junction-a/history?type=VEHICLE_ARRIVED,MODE_CHANGED')).body);
    expect(new Set(byType.records.map((r) => r.type))).toEqual(new Set(['VEHICLE_ARRIVED', 'MODE_CHANGED']));

    const east = HistoryResponse.parse((await request(app).get('/api/junctions/junction-a/history?direction=EAST&type=VEHICLE_ARRIVED')).body);
    expect(east.records).toHaveLength(1);
    expect(east.records[0]?.direction).toBe('EAST');

    const emergency = HistoryResponse.parse((await request(app).get('/api/junctions/junction-a/history?mode=EMERGENCY')).body);
    expect(emergency.records.length).toBeGreaterThan(0);
    expect(emergency.records.every((r) => r.mode === 'EMERGENCY')).toBe(true);
  });

  it('pages with limit and before_id', async () => {
    await seed();
    const first = HistoryResponse.parse((await request(app).get('/api/junctions/junction-a/history?limit=2')).body);
    expect(first.records).toHaveLength(2);
    expect(first.next_before_id).toBe(first.records[1]?.id);
    const next = HistoryResponse.parse((await request(app).get(`/api/junctions/junction-a/history?limit=2&before_id=${first.next_before_id}`)).body);
    expect(next.records[0]!.id!).toBeLessThan(first.records[1]!.id!);
  });

  it.each(['type=NOT_A_TYPE', 'limit=0', 'limit=10000', 'since=last-week', 'mode=PANIC'])('rejects ?%s', async (qs) => {
    const res = await request(app).get(`/api/junctions/junction-a/history?${qs}`);
    expect(res.status).toBe(400);
  });
});

describe('live stream (SSE)', () => {
  it('sends a snapshot on connect and pushes changes as they happen', async () => {
    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    const events: { event: string; data: unknown }[] = [];
    let buffer = '';
    const req = http.get(`http://127.0.0.1:${port}/api/junctions/junction-a/stream`, (res) => {
      expect(res.headers['content-type']).toContain('text/event-stream');
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        buffer += chunk;
        let cut: number;
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const event = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (event && data) events.push({ event, data: JSON.parse(data) });
        }
      });
    });

    try {
      await waitFor(() => events.length, (n) => n > 0);
      expect(events[0]?.event).toBe('snapshot');
      JunctionResponse.parse(events[0]?.data);

      await request(app).post('/api/telemetry/events').send(telemetry({ direction: 'WEST' }));
      await waitFor(
        () => events,
        (es) => es.some((e) => e.event === 'snapshot' && (e.data as { queues: { WEST: number } }).queues.WEST === 1),
      );
      expect(events.some((e) => e.event === 'audit' && (e.data as { type: string }[]).some((a) => a.type === 'VEHICLE_ARRIVED'))).toBe(true);
    } finally {
      req.destroy();
      rt.hub.close();
      await new Promise((r) => server.close(r));
    }
  });

  it('sends ping events so clients can tell a live stream from a dead one', async () => {
    rt.stop();
    rt = createRuntime({ store: new MemoryStore(), storeKind: 'memory', plcLatencyMs: 10, liveHeartbeatMs: 40, log: () => undefined });
    app = createApp(rt, { log: () => undefined });
    await rt.engine.createJunction({ id: 'junction-a' });
    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    let body = '';
    const req = http.get(`http://127.0.0.1:${port}/api/junctions/junction-a/stream`, (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
    });
    try {
      const text = await waitFor(() => body, (b) => b.includes('event: ping'));
      const data = /event: ping\ndata: (.+)/.exec(text)?.[1];
      expect(JSON.parse(data!).server_time).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    } finally {
      req.destroy();
      rt.hub.close();
      await new Promise((r) => server.close(r));
    }
  });

  it('returns 404 (not a stream) for an unknown junction', async () => {
    const res = await request(app).get('/api/junctions/junction-z/stream');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toContain('application/json');
  });
});

describe('concurrent stress test', () => {
  it('handles truck + emergency + manual override + duplicate + stale ACK fired together', async () => {
    await waitFor(junction, (j) => j.actual_state === 'ALL_RED');
    await request(app).post('/api/telemetry/events').send(telemetry({ vehicle_id: 'car-0', direction: 'NORTH', vehicle_type: 'EMPLOYEE_VEHICLE' }));
    await waitFor(junction, (j) => j.actual_state === 'GREEN(NS)');

    const emergency = telemetry({ vehicle_id: 'amb-1', direction: 'EAST', vehicle_type: 'EMERGENCY' });
    const responses = await Promise.all([
      request(app).post('/api/telemetry/events').send(telemetry({ vehicle_id: 'truck-1', direction: 'WEST', vehicle_type: 'TRUCK' })),
      request(app).post('/api/telemetry/events').send(emergency),
      request(app).post('/api/junctions/junction-a/commands').send({ command: 'MANUAL_GREEN_REQUEST', operator_id: 'op-1', direction: 'NORTH' }),
      request(app).post('/api/telemetry/events').send(emergency),
      request(app).post('/api/controller/ack').send({ junction_id: 'junction-a', status: 'ACK', command_id: 'junction-a-999' }),
    ]);

    expect(responses.every((r) => r.status < 500)).toBe(true);
    const codes = responses.map((r) => r.body.code ?? r.body.delivery);
    expect(codes.filter((c) => c === 'DUPLICATE_EVENT')).toHaveLength(1);
    // the manual request lands either before the emergency (then gets cancelled) or after it (then refused)
    expect(['MANUAL_ACCEPTED', 'EMERGENCY_ACTIVE']).toContain(codes[2]);

    const j = await junction();
    expect(j.mode).toBe('EMERGENCY');
    expect(j.manual).toBeNull();
    expect(j.queues).toMatchObject({ NORTH: 1, EAST: 1, WEST: 1 });
    expect(j.desired_state).toBe('YELLOW(NS)');

    const history = HistoryResponse.parse((await request(app).get('/api/junctions/junction-a/history?type=VEHICLE_ARRIVED')).body);
    expect(history.records.filter((r) => r.data.vehicleId === 'amb-1')).toHaveLength(1);
  });
});

describe('docs and plumbing', () => {
  it('serves the OpenAPI document and Swagger UI', async () => {
    const spec = await request(app).get('/api/openapi.json');
    expect(spec.status).toBe(200);
    expect(spec.body.openapi).toBe('3.1.0');
    for (const path of [
      '/api/telemetry/events',
      '/api/junctions',
      '/api/junctions/{id}',
      '/api/junctions/{id}/commands',
      '/api/junctions/{id}/history',
      '/api/junctions/{id}/stream',
      '/api/controller/ack',
    ]) {
      expect(spec.body.paths).toHaveProperty([path]);
    }
    const ui = await request(app).get('/api/docs/');
    expect(ui.status).toBe(200);
    expect(ui.text).toContain('swagger');
  });

  it('reports health', async () => {
    const res = await request(app).get('/api/health');
    expect(HealthResponse.parse(res.body)).toMatchObject({ status: 'ok', store: 'memory', junctions: 1 });
  });

  it('sends CORS headers', async () => {
    const res = await request(app).get('/api/health').set('Origin', 'https://console.example');
    expect(res.headers['access-control-allow-origin']).toBe('https://console.example');
  });

  it('answers unknown routes with a JSON 404', async () => {
    const res = await request(app).delete('/api/junctions/junction-a');
    expect(res.status).toBe(404);
    expect(ErrorResponse.parse(res.body).error.code).toBe('ROUTE_NOT_FOUND');
  });
});
