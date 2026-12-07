import { z } from 'zod';
import {
  AUDIT_TYPES,
  DIRECTIONS,
  MODES,
  PHASES,
  VEHICLE_TYPES,
} from '../domain/index.js';
import {
  CommandBody,
  ControllerAckBody,
  ControllerSettingsBody,
  CreateJunctionBody,
  TelemetryBody,
} from './schemas.js';

// Response shapes. Besides feeding the docs, the API tests parse real responses with these,
// so the documentation can't drift from what the server actually returns.
const Iso = z.iso.datetime();
const Direction = z.enum(DIRECTIONS);
const Phase = z.enum(PHASES);
const Light = z.enum(['GREEN', 'YELLOW', 'RED']);
const Signals = z.strictObject({
  NORTH: Light.optional(),
  SOUTH: Light.optional(),
  EAST: Light.optional(),
  WEST: Light.optional(),
});

export const JunctionResponse = z
  .strictObject({
    id: z.string(),
    name: z.string(),
    version: z.number().int(),
    mode: z.enum(MODES),
    directions: z.array(Direction),
    desired_state: z.string().meta({ examples: ['GREEN(NS)', 'YELLOW(EW)', 'ALL_RED'] }),
    actual_state: z.string().nullable().meta({ description: 'Last state the controller confirmed; null = unknown' }),
    desired_signals: Signals,
    actual_signals: Signals.nullable(),
    in_sync: z.boolean(),
    stage: z
      .strictObject({
        aspect: z.enum(['GREEN', 'YELLOW', 'ALL_RED']),
        phase: Phase.nullable(),
        since: Iso,
        hold_until: Iso.meta({ description: 'End of yellow / all-red, or of min green' }),
      })
      .nullable(),
    next_phase: Phase.nullable(),
    controller: z.strictObject({
      status: z.enum(['ONLINE', 'OFFLINE']),
      pending_command: z
        .strictObject({ id: z.string(), target: z.string(), issued_at: Iso, deadline: Iso })
        .nullable(),
    }),
    queues: z.strictObject({
      NORTH: z.number().int().nonnegative(),
      SOUTH: z.number().int().nonnegative(),
      EAST: z.number().int().nonnegative(),
      WEST: z.number().int().nonnegative(),
    }),
    waiting: z.array(
      z.strictObject({
        vehicle_id: z.string(),
        vehicle_type: z.enum(VEHICLE_TYPES),
        direction: Direction,
        arrived_at: Iso,
      }),
    ),
    scores: z.array(
      z.strictObject({
        phase: Phase,
        queue: z.number().int(),
        top_priority: z.number().int(),
        oldest_wait_s: z.number(),
        starving: z.boolean(),
        score: z.number(),
      }),
    ),
    manual: z
      .strictObject({ operator_id: z.string(), direction: Direction, phase: Phase, since: Iso, expires_at: Iso })
      .nullable(),
    emergency: z.strictObject({ vehicle_id: z.string(), direction: Direction, phase: Phase }).nullable(),
    fault: z.strictObject({ code: z.string(), message: z.string(), at: Iso }).nullable(),
    recovering: z.boolean(),
    timings: z.strictObject({
      yellow_ms: z.number().int(),
      all_red_ms: z.number().int(),
      min_green_ms: z.number().int(),
      max_green_ms: z.number().int(),
      starvation_ms: z.number().int(),
      ack_timeout_ms: z.number().int(),
      manual_override_ms: z.number().int(),
      max_manual_override_ms: z.number().int(),
    }),
    server_time: Iso,
  })
  .meta({ title: 'Junction' });

export const OutcomeResponse = z
  .strictObject({
    status: z.enum(['APPLIED', 'IGNORED', 'REJECTED']),
    code: z.string().meta({ examples: ['QUEUED', 'DUPLICATE_EVENT', 'STALE_SEQUENCE', 'MANUAL_CONFLICT'] }),
    message: z.string(),
    junction: JunctionResponse.optional(),
  })
  .meta({ title: 'Outcome' });

export const ErrorResponse = z
  .strictObject({
    error: z.strictObject({
      code: z.string(),
      message: z.string(),
      details: z.array(z.strictObject({ path: z.string(), message: z.string() })).optional(),
    }),
  })
  .meta({ title: 'Error' });

export const AuditEntry = z
  .strictObject({
    id: z.number().int().nullable(),
    junction_id: z.string(),
    at: Iso,
    type: z.enum(AUDIT_TYPES),
    mode: z.enum(MODES),
    direction: Direction.nullable(),
    phase: Phase.nullable(),
    message: z.string(),
    data: z.record(z.string(), z.unknown()),
  })
  .meta({ title: 'AuditEntry' });

export const HistoryResponse = z
  .strictObject({
    junction_id: z.string(),
    count: z.number().int(),
    next_before_id: z.number().int().nullable(),
    records: z.array(AuditEntry),
  })
  .meta({ title: 'History' });

export const ControllerStatusResponse = z
  .strictObject({
    junction_id: z.string(),
    online: z.boolean(),
    auto_ack: z.boolean(),
    latency_ms: z.number().int(),
    shown_signals: Signals.nullable(),
    awaiting_command: z.strictObject({ command_id: z.string(), target: z.string() }).nullable(),
    scripted_response: z.strictObject({ status: z.enum(['ACK', 'NACK']), delay_ms: z.number().int() }).nullable(),
  })
  .meta({ title: 'ControllerStatus' });

export const InjectionResponse = z
  .strictObject({
    delivery: z.enum(['NOW', 'DELAYED', 'NEXT_COMMAND']),
    detail: z.string(),
    controller: ControllerStatusResponse,
  })
  .meta({ title: 'ControllerInjection' });

export const HealthResponse = z
  .strictObject({
    status: z.literal('ok'),
    store: z.enum(['mysql', 'memory']),
    junctions: z.number().int(),
    live_clients: z.number().int(),
    uptime_s: z.number().int(),
    server_time: Iso,
  })
  .meta({ title: 'Health' });

function schema(s: z.ZodType, io: 'input' | 'output'): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(s, { io, unrepresentable: 'any' });
  return rest;
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (name: string, description: string) => ({ description, content: { 'application/json': { schema: ref(name) } } });
const error = (description: string) => json('Error', description);
const body = (name: string, examples: Record<string, unknown>) => ({
  required: true,
  content: {
    'application/json': {
      schema: ref(name),
      examples: Object.fromEntries(Object.entries(examples).map(([k, value]) => [k, { value }])),
    },
  },
});
const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'junction-a' };

export const openApiDocument = {
  openapi: '3.1.0',
  info: {
    title: 'Factory Traffic & Bay Interlock API',
    version: '1.0.0',
    description: [
      'Clients send telemetry and operator intents; signal states are only ever set by the engine.',
      '',
      'Domain decisions come back as `{ status, code, message, junction }`: 202 when applied, 200 when ignored',
      '(duplicate / stale), 409 when refused because of the junction state, 422 when the request is valid JSON',
      'but makes no sense for that junction. Transport problems use `{ error: { code, message } }`.',
    ].join('\n'),
  },
  tags: [
    { name: 'Telemetry' },
    { name: 'Junctions' },
    { name: 'Controller simulation' },
    { name: 'System' },
  ],
  paths: {
    '/api/telemetry/events': {
      post: {
        tags: ['Telemetry'],
        summary: 'Ingest a vehicle event (idempotent by event_id)',
        description:
          'Duplicates by `event_id` are ignored. `sequence_no` is per vehicle: an event at or below the last one seen for that vehicle is stale and ignored. Queues never go below zero.',
        requestBody: body('TelemetryEvent', {
          arrival: {
            event_id: 'evt-0001',
            event_type: 'VEHICLE_ARRIVED',
            junction_id: 'junction-a',
            vehicle_id: 'FL-07',
            vehicle_type: 'FORKLIFT',
            direction: 'NORTH',
            sequence_no: 1,
            timestamp: '2026-12-07T09:30:00Z',
          },
          emergency: {
            event_id: 'evt-0002',
            event_type: 'VEHICLE_ARRIVED',
            junction_id: 'junction-a',
            vehicle_id: 'AMB-1',
            vehicle_type: 'EMERGENCY',
            direction: 'EAST',
            sequence_no: 1,
            timestamp: '2026-12-07T09:30:02Z',
          },
          cleared: {
            event_id: 'evt-0003',
            event_type: 'VEHICLE_CLEARED',
            junction_id: 'junction-a',
            vehicle_id: 'FL-07',
            vehicle_type: 'FORKLIFT',
            direction: 'NORTH',
            sequence_no: 2,
            timestamp: '2026-12-07T09:30:20Z',
          },
        }),
        responses: {
          202: json('Outcome', 'Applied'),
          200: json('Outcome', 'Ignored: duplicate event_id or stale sequence_no'),
          400: error('Malformed payload'),
          404: error('Unknown junction'),
          422: json('Outcome', 'Direction not present at this junction'),
          503: error('Database unreachable'),
        },
      },
    },
    '/api/junctions': {
      get: {
        tags: ['Junctions'],
        summary: 'List junctions with their live state',
        responses: {
          200: {
            description: 'All junctions',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { junctions: { type: 'array', items: ref('Junction') } } },
              },
            },
          },
        },
      },
      post: {
        tags: ['Junctions'],
        summary: 'Create and configure a junction',
        requestBody: body('CreateJunction', {
          fourWay: { id: 'junction-b', name: 'Junction B' },
          tJunction: { id: 'junction-c', name: 'Junction C (dock)', directions: ['NORTH', 'SOUTH', 'EAST'], min_green_ms: 6000 },
        }),
        responses: {
          201: json('Junction', 'Created; the controller is sent an initial ALL_RED'),
          400: error('Malformed payload'),
          409: error('Id already in use'),
          422: error('Invalid configuration'),
        },
      },
    },
    '/api/junctions/{id}': {
      get: {
        tags: ['Junctions'],
        summary: 'Junction state: desired vs actual signals, queues, mode, controller',
        parameters: [idParam],
        responses: { 200: json('Junction', 'Current state'), 404: error('Unknown junction') },
      },
    },
    '/api/junctions/{id}/commands': {
      post: {
        tags: ['Junctions'],
        summary: 'Operator intent: MANUAL_GREEN_REQUEST or RETURN_TO_AUTOMATIC',
        description:
          'Manual green always goes through YELLOW → ALL_RED. Refused (409) during EMERGENCY, DEGRADED and FAIL_SAFE, and when another operator holds an override for the other phase. RETURN_TO_AUTOMATIC releases a manual override, or starts recovery from DEGRADED / FAIL_SAFE.',
        parameters: [idParam],
        requestBody: body('OperatorCommand', {
          manualGreen: { command: 'MANUAL_GREEN_REQUEST', operator_id: 'op-shift-a', direction: 'NORTH', duration_seconds: 60 },
          returnToAutomatic: { command: 'RETURN_TO_AUTOMATIC', operator_id: 'op-shift-a' },
        }),
        responses: {
          202: json('Outcome', 'Accepted'),
          200: json('Outcome', 'Nothing to do'),
          400: error('Malformed payload (including any attempt to write signal states)'),
          404: error('Unknown junction'),
          409: json('Outcome', 'Refused in the current state'),
          422: json('Outcome', 'Direction not present at this junction'),
        },
      },
    },
    '/api/junctions/{id}/history': {
      get: {
        tags: ['Junctions'],
        summary: 'Immutable audit log, newest first',
        parameters: [
          idParam,
          { name: 'type', in: 'query', schema: { type: 'string' }, description: 'Comma-separated audit types', example: 'MODE_CHANGED,SIGNAL_COMMANDED' },
          { name: 'mode', in: 'query', schema: { type: 'string', enum: [...MODES] } },
          { name: 'direction', in: 'query', schema: { type: 'string', enum: [...DIRECTIONS] }, description: "Also matches junction-wide rows for that direction's phase" },
          { name: 'phase', in: 'query', schema: { type: 'string', enum: [...PHASES] } },
          { name: 'since', in: 'query', schema: { type: 'string' }, description: 'ISO 8601 or epoch ms' },
          { name: 'until', in: 'query', schema: { type: 'string' }, description: 'ISO 8601 or epoch ms' },
          { name: 'before_id', in: 'query', schema: { type: 'integer' }, description: 'Cursor from next_before_id' },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 500, default: 100 } },
        ],
        responses: { 200: json('History', 'Matching entries'), 400: error('Bad filter'), 404: error('Unknown junction') },
      },
    },
    '/api/junctions/{id}/stream': {
      get: {
        tags: ['Junctions'],
        summary: 'Live updates (Server-Sent Events)',
        description:
          'Sends `snapshot` (a Junction) on connect and after every change, and `audit` (an array of AuditEntry) as entries are written. A `ping` event (`{ server_time }`) every 15 s lets clients detect a dead connection.',
        parameters: [idParam],
        responses: {
          200: { description: 'Event stream', content: { 'text/event-stream': { schema: { type: 'string' } } } },
          404: error('Unknown junction'),
        },
      },
    },
    '/api/controller/ack': {
      post: {
        tags: ['Controller simulation'],
        summary: 'Simulate controller responses: ACK, NACK, OFFLINE, delayed ACK',
        description: [
          '- With a command waiting at the simulated PLC (see `auto_ack: false`), the response applies to it.',
          '- Otherwise it is held for the **next** command, e.g. a NACK or an ACK delayed past the timeout.',
          '- `OFFLINE` takes the controller offline at once. An `ACK` while offline brings it back with a status report.',
          '- `command_id` that is not the waiting command is forwarded as-is, to show stale ACKs being ignored.',
          '- `reported_signals` makes the ACK report different lamps than were commanded (divergence).',
        ].join('\n'),
        requestBody: body('ControllerAck', {
          nackNext: { junction_id: 'junction-a', status: 'NACK' },
          delayedAck: { junction_id: 'junction-a', status: 'ACK', delay_ms: 5000 },
          offline: { junction_id: 'junction-a', status: 'OFFLINE' },
          backOnline: { junction_id: 'junction-a', status: 'ACK' },
          divergentReport: {
            junction_id: 'junction-a',
            status: 'ACK',
            reported_signals: { NORTH: 'RED', SOUTH: 'RED', EAST: 'RED', WEST: 'RED' },
          },
        }),
        responses: {
          202: json('ControllerInjection', 'Delivered, scheduled, or held for the next command'),
          400: error('Malformed payload'),
          404: error('Unknown junction'),
          409: error('Not possible in the controller state (e.g. NACK while offline)'),
        },
      },
    },
    '/api/controller/{id}': {
      get: {
        tags: ['Controller simulation'],
        summary: 'Simulated PLC state: lamps shown, waiting command, injected fault',
        parameters: [idParam],
        responses: { 200: json('ControllerStatus', 'Device state'), 404: error('Unknown junction') },
      },
      patch: {
        tags: ['Controller simulation'],
        summary: 'Switch auto-ACK on/off and set latency',
        parameters: [idParam],
        requestBody: body('ControllerSettings', { manualAcks: { auto_ack: false }, slow: { latency_ms: 800 } }),
        responses: { 200: json('ControllerStatus', 'Updated'), 400: error('Malformed payload'), 404: error('Unknown junction') },
      },
    },
    '/api/health': {
      get: { tags: ['System'], summary: 'Liveness and store type', responses: { 200: json('Health', 'Up') } },
    },
  },
  components: {
    schemas: {
      TelemetryEvent: schema(TelemetryBody, 'input'),
      OperatorCommand: schema(CommandBody, 'input'),
      CreateJunction: schema(CreateJunctionBody, 'input'),
      ControllerAck: schema(ControllerAckBody, 'input'),
      ControllerSettings: schema(ControllerSettingsBody, 'input'),
      Junction: schema(JunctionResponse, 'output'),
      Outcome: schema(OutcomeResponse, 'output'),
      Error: schema(ErrorResponse, 'output'),
      AuditEntry: schema(AuditEntry, 'output'),
      History: schema(HistoryResponse, 'output'),
      ControllerStatus: schema(ControllerStatusResponse, 'output'),
      ControllerInjection: schema(InjectionResponse, 'output'),
      Health: schema(HealthResponse, 'output'),
    },
  },
};
