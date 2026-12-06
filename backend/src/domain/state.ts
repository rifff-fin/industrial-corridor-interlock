import type { JunctionConfig } from './config.js';
import { ALL_RED } from './signals.js';
import {
  PHASE_OF,
  type Direction,
  type Mode,
  type Phase,
  type SignalState,
  type VehicleType,
} from './types.js';

export interface VehicleRecord {
  vehicleId: string;
  type: VehicleType;
  direction: Direction;
  status: 'QUEUED' | 'CLEARED';
  lastSeq: number;
  arrivedAt: number;
  updatedAt: number;
}

export interface PendingCommand {
  id: string;
  target: SignalState;
  issuedAt: number;
  deadline: number;
}

export interface ManualOverride {
  phase: Phase;
  direction: Direction;
  operatorId: string;
  since: number;
  expiresAt: number;
}

export interface Fault {
  code: string;
  message: string;
  at: number;
}

// Plain JSON on purpose: this is exactly what gets persisted and restored.
export interface JunctionState {
  junctionId: string;
  version: number;
  mode: Mode;
  desired: SignalState;
  actual: SignalState | null; // null = we don't know what the controller is showing
  actualSince: number | null; // stage timers run from confirmation, not from when we asked
  pending: PendingCommand | null;
  timedOut: PendingCommand | null; // a late ACK for this still tells us the real state
  controller: 'ONLINE' | 'OFFLINE';
  nextPhase: Phase | null;
  manual: ManualOverride | null;
  fault: Fault | null;
  recovering: boolean;
  lastGreenEnded: Record<Phase, number>;
  vehicles: Record<string, VehicleRecord>;
  commandSeq: number;
}

export function createInitialState(config: JunctionConfig, now: number): JunctionState {
  return {
    junctionId: config.id,
    version: 0,
    mode: 'AUTOMATIC',
    desired: ALL_RED,
    actual: null,
    actualSince: null,
    pending: null,
    timedOut: null,
    controller: 'ONLINE',
    nextPhase: null,
    manual: null,
    fault: null,
    recovering: false,
    lastGreenEnded: { NS: now, EW: now },
    vehicles: {},
    commandSeq: 0,
  };
}

export function queuedVehicles(state: JunctionState): VehicleRecord[] {
  return Object.values(state.vehicles)
    .filter((v) => v.status === 'QUEUED')
    .sort((a, b) => a.arrivedAt - b.arrivedAt || a.vehicleId.localeCompare(b.vehicleId));
}

export function queueCounts(
  state: JunctionState,
  directions: readonly Direction[],
): Record<Direction, number> {
  const counts = { NORTH: 0, SOUTH: 0, EAST: 0, WEST: 0 };
  for (const v of queuedVehicles(state)) {
    if (directions.includes(v.direction)) counts[v.direction] += 1;
  }
  return counts;
}

// First-come first-served between emergency vehicles on conflicting approaches.
export function emergencyPhase(state: JunctionState): Phase | null {
  const first = queuedVehicles(state).find((v) => v.type === 'EMERGENCY');
  return first ? PHASE_OF[first.direction] : null;
}
