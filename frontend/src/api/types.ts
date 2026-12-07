// Mirrors the backend wire format (backend/src/api/views.ts). Field names stay snake_case on purpose:
// these objects come straight off the wire and are rendered without remapping.

export const DIRECTIONS = ['NORTH', 'SOUTH', 'EAST', 'WEST'] as const;
export type Direction = (typeof DIRECTIONS)[number];

export type Phase = 'NS' | 'EW';
export const PHASE_OF: Record<Direction, Phase> = { NORTH: 'NS', SOUTH: 'NS', EAST: 'EW', WEST: 'EW' };

// Highest priority first, as in the spec.
export const VEHICLE_TYPES = ['EMERGENCY', 'TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE'] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const MODES = ['AUTOMATIC', 'MANUAL', 'EMERGENCY', 'DEGRADED', 'FAIL_SAFE'] as const;
export type Mode = (typeof MODES)[number];

export type Light = 'GREEN' | 'YELLOW' | 'RED';
export type Heads = Partial<Record<Direction, Light>>;

export interface JunctionView {
  id: string;
  name: string;
  version: number;
  mode: Mode;
  directions: Direction[];
  desired_state: string;
  actual_state: string | null;
  desired_signals: Heads;
  actual_signals: Heads | null;
  in_sync: boolean;
  stage: { aspect: 'GREEN' | 'YELLOW' | 'ALL_RED'; phase: Phase | null; since: string; hold_until: string } | null;
  next_phase: Phase | null;
  controller: {
    status: 'ONLINE' | 'OFFLINE';
    pending_command: { id: string; target: string; issued_at: string; deadline: string } | null;
  };
  queues: Partial<Record<Direction, number>>;
  waiting: { vehicle_id: string; vehicle_type: VehicleType; direction: Direction; arrived_at: string }[];
  scores: { phase: Phase; queue: number; top_priority: number; oldest_wait_s: number; starving: boolean; score: number }[];
  manual: { operator_id: string; direction: Direction; phase: Phase; since: string; expires_at: string } | null;
  emergency: { vehicle_id: string; direction: Direction; phase: Phase } | null;
  fault: { code: string; message: string; at: string } | null;
  recovering: boolean;
  timings: {
    yellow_ms: number;
    all_red_ms: number;
    min_green_ms: number;
    max_green_ms: number;
    starvation_ms: number;
    ack_timeout_ms: number;
    manual_override_ms: number;
    max_manual_override_ms: number;
  };
  server_time: string;
}

export const AUDIT_TYPES = [
  'JUNCTION_CREATED',
  'ENGINE_RESTARTED',
  'VEHICLE_ARRIVED',
  'VEHICLE_CLEARED',
  'EVENT_DUPLICATE',
  'EVENT_STALE',
  'SIGNAL_COMMANDED',
  'CONTROLLER_ACK',
  'CONTROLLER_LATE_ACK',
  'CONTROLLER_NACK',
  'CONTROLLER_TIMEOUT',
  'CONTROLLER_OFFLINE',
  'CONTROLLER_ONLINE',
  'STATE_DIVERGENCE',
  'FEEDBACK_IGNORED',
  'MODE_CHANGED',
  'PHASE_DECISION',
  'EMERGENCY_PREEMPTION',
  'EMERGENCY_UNSERVED',
  'MANUAL_ACCEPTED',
  'MANUAL_EXTENDED',
  'MANUAL_RETARGETED',
  'MANUAL_RELEASED',
  'MANUAL_EXPIRED',
  'MANUAL_CANCELLED',
  'COMMAND_REJECTED',
  'RECOVERY_STARTED',
  'RECOVERY_COMPLETED',
  'INVARIANT_VIOLATION',
] as const;
export type AuditType = (typeof AUDIT_TYPES)[number];

export interface AuditEntry {
  id: number | null;
  junction_id: string;
  at: string;
  type: AuditType;
  mode: Mode;
  direction: Direction | null;
  phase: Phase | null;
  message: string;
  data: Record<string, unknown>;
}

export interface HistoryPage {
  junction_id: string;
  count: number;
  next_before_id: number | null;
  records: AuditEntry[];
}

export type OutcomeStatus = 'APPLIED' | 'IGNORED' | 'REJECTED';

export interface Outcome {
  status: OutcomeStatus;
  code: string;
  message: string;
  junction?: JunctionView;
}

export interface DeviceView {
  junction_id: string;
  online: boolean;
  auto_ack: boolean;
  latency_ms: number;
  shown_signals: Heads | null;
  awaiting_command: { command_id: string; target: { aspect: string; phase: Phase | null } } | null;
  scripted_response: { status: string; delay_ms: number } | null;
}

export interface InjectionResult {
  delivery: 'NOW' | 'DELAYED' | 'NEXT_COMMAND';
  detail: string;
  controller: DeviceView;
}

export interface Health {
  status: string;
  store: string;
  junctions: number;
  live_clients: number;
  uptime_s: number;
  server_time: string;
}

export interface TelemetryEvent {
  event_id: string;
  event_type: 'VEHICLE_ARRIVED' | 'VEHICLE_CLEARED';
  junction_id: string;
  vehicle_id: string;
  vehicle_type: VehicleType;
  direction: Direction;
  sequence_no: number;
  timestamp: string;
}

export type OperatorCommand =
  | { command: 'MANUAL_GREEN_REQUEST'; operator_id: string; direction: Direction; duration_seconds?: number }
  | { command: 'RETURN_TO_AUTOMATIC'; operator_id: string };

export interface ControllerInjection {
  junction_id: string;
  status: 'ACK' | 'NACK' | 'OFFLINE';
  command_id?: string;
  delay_ms?: number;
}

export interface NewJunction {
  id: string;
  name?: string;
  directions?: Direction[];
  min_green_ms?: number;
  max_green_ms?: number;
  starvation_ms?: number;
  ack_timeout_ms?: number;
  manual_override_ms?: number;
}

export interface HistoryFilter {
  type?: string; // one type or a comma list
  direction?: Direction;
  mode?: Mode;
}
