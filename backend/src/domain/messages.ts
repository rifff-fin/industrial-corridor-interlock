import type {
  Direction,
  Mode,
  Phase,
  SignalHeads,
  SignalState,
  VehicleType,
} from './types.js';

export const TELEMETRY_TYPES = ['VEHICLE_ARRIVED', 'VEHICLE_CLEARED'] as const;
export type TelemetryType = (typeof TELEMETRY_TYPES)[number];

export interface TelemetryEvent {
  eventId: string;
  type: TelemetryType;
  junctionId: string;
  vehicleId: string;
  vehicleType: VehicleType;
  direction: Direction;
  sequenceNo: number;
  timestamp: number;
}

export type OperatorCommand =
  | { type: 'MANUAL_GREEN_REQUEST'; operatorId: string; direction: Direction; durationMs?: number }
  | { type: 'RETURN_TO_AUTOMATIC'; operatorId: string };

export const FEEDBACK_STATUSES = ['ACK', 'NACK', 'OFFLINE'] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export interface ControllerFeedback {
  status: FeedbackStatus;
  commandId?: string | null; // absent on an ACK = heartbeat / status report
  reportedSignals?: SignalHeads;
  reason?: string;
}

export type JunctionInput =
  | { kind: 'TELEMETRY'; event: TelemetryEvent }
  | { kind: 'OPERATOR'; command: OperatorCommand }
  | { kind: 'CONTROLLER'; feedback: ControllerFeedback }
  | { kind: 'TICK' }
  | { kind: 'RESTORE' }; // first input after the process restarts

export interface ControllerCommand {
  commandId: string;
  junctionId: string;
  target: SignalState;
  signals: SignalHeads;
  issuedAt: number;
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

export interface AuditRecord {
  junctionId: string;
  at: number;
  type: AuditType;
  mode: Mode;
  direction: Direction | null;
  phase: Phase | null;
  message: string;
  data: Record<string, unknown>;
}

export type OutcomeStatus = 'APPLIED' | 'IGNORED' | 'REJECTED';

export interface Outcome {
  status: OutcomeStatus;
  code: string;
  message: string;
}
