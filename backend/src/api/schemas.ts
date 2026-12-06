import { z } from 'zod';
import {
  AUDIT_TYPES,
  DIRECTIONS,
  FEEDBACK_STATUSES,
  MODES,
  PHASES,
  TELEMETRY_TYPES,
  VEHICLE_TYPES,
} from '../domain/index.js';
import { MAX_INJECTED_DELAY_MS } from '../controller/simulated-plc.js';
import { HISTORY_MAX_LIMIT } from '../engine/index.js';

const direction = z.enum(DIRECTIONS);
const light = z.enum(['GREEN', 'YELLOW', 'RED']);
const junctionId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/, 'lowercase slug, e.g. "junction-b"');
const operatorId = z.string().trim().min(1).max(64);

// ISO 8601 with offset, or epoch milliseconds.
const instant = z
  .union([z.iso.datetime({ offset: true }), z.number().int().nonnegative()])
  .transform((v) => (typeof v === 'number' ? v : Date.parse(v)))
  .meta({ description: 'ISO 8601 timestamp or epoch milliseconds' });

export const TelemetryBody = z
  .strictObject({
    event_id: z.string().trim().min(1).max(100),
    event_type: z.enum(TELEMETRY_TYPES),
    junction_id: junctionId,
    vehicle_id: z.string().trim().min(1).max(64),
    vehicle_type: z.enum(VEHICLE_TYPES),
    direction,
    sequence_no: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    timestamp: instant,
  })
  .meta({ title: 'TelemetryEvent' });

// Intents only. There is deliberately no way to write a signal state.
export const CommandBody = z
  .discriminatedUnion('command', [
    z.strictObject({
      command: z.literal('MANUAL_GREEN_REQUEST'),
      operator_id: operatorId,
      direction,
      duration_seconds: z.number().int().min(5).max(3600).optional(),
    }),
    z.strictObject({
      command: z.literal('RETURN_TO_AUTOMATIC'),
      operator_id: operatorId,
    }),
  ])
  .meta({ title: 'OperatorCommand' });

export const CreateJunctionBody = z
  .strictObject({
    id: junctionId,
    name: z.string().trim().min(1).max(80).optional(),
    directions: z.array(direction).min(2).max(4).optional(),
    min_green_ms: z.number().int().optional(),
    max_green_ms: z.number().int().optional(),
    starvation_ms: z.number().int().optional(),
    ack_timeout_ms: z.number().int().optional(),
    manual_override_ms: z.number().int().optional(),
    max_manual_override_ms: z.number().int().optional(),
  })
  .meta({ title: 'CreateJunction' });

const signals = z.strictObject({
  NORTH: light.optional(),
  SOUTH: light.optional(),
  EAST: light.optional(),
  WEST: light.optional(),
});

export const ControllerAckBody = z
  .strictObject({
    junction_id: junctionId,
    status: z.enum(FEEDBACK_STATUSES),
    command_id: z.string().trim().min(1).max(64).optional(),
    delay_ms: z.number().int().min(0).max(MAX_INJECTED_DELAY_MS).optional(),
    reported_signals: signals.optional(),
  })
  .meta({ title: 'ControllerAck' });

export const ControllerSettingsBody = z
  .strictObject({
    auto_ack: z.boolean().optional(),
    latency_ms: z.number().int().min(0).max(10_000).optional(),
  })
  .meta({ title: 'ControllerSettings' });

// Query strings arrive as text.
const queryInstant = z
  .string()
  .transform((v, ctx) => {
    const n = /^\d+$/.test(v) ? Number(v) : Date.parse(v);
    if (Number.isNaN(n)) {
      ctx.addIssue({ code: 'custom', message: 'expected ISO 8601 or epoch milliseconds' });
      return z.NEVER;
    }
    return n;
  });

export const HistoryQuery = z.object({
  type: z
    .string()
    .transform((v) => v.split(',').map((t) => t.trim()).filter(Boolean))
    .pipe(z.array(z.enum(AUDIT_TYPES)))
    .optional(),
  mode: z.enum(MODES).optional(),
  direction: direction.optional(),
  phase: z.enum(PHASES).optional(),
  since: queryInstant.optional(),
  until: queryInstant.optional(),
  before_id: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(HISTORY_MAX_LIMIT).optional(),
});
