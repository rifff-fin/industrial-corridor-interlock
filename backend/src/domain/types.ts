export const DIRECTIONS = ['NORTH', 'SOUTH', 'EAST', 'WEST'] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const PHASES = ['NS', 'EW'] as const;
export type Phase = (typeof PHASES)[number];

export const PHASE_OF: Readonly<Record<Direction, Phase>> = {
  NORTH: 'NS',
  SOUTH: 'NS',
  EAST: 'EW',
  WEST: 'EW',
};

export const VEHICLE_TYPES = ['EMERGENCY', 'TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE'] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const MODES = ['AUTOMATIC', 'MANUAL', 'EMERGENCY', 'DEGRADED', 'FAIL_SAFE'] as const;
export type Mode = (typeof MODES)[number];

export type Aspect = 'GREEN' | 'YELLOW' | 'ALL_RED';
export type Light = 'GREEN' | 'YELLOW' | 'RED';

// Junction-wide signal state. `phase` is null only for ALL_RED.
export interface SignalState {
  aspect: Aspect;
  phase: Phase | null;
}

// Per-approach lights, as a controller would display or report them.
export type SignalHeads = Partial<Record<Direction, Light>>;

export function isFaulted(mode: Mode): boolean {
  return mode === 'DEGRADED' || mode === 'FAIL_SAFE';
}
