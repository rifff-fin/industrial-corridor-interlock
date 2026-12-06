import { DomainError } from './errors.js';
import { DIRECTIONS, PHASE_OF, type Direction } from './types.js';

// Clearance timings come from the safety spec and are intentionally not configurable per junction.
export const YELLOW_MS = 5_000;
export const ALL_RED_MS = 2_000;

export interface JunctionTimings {
  minGreenMs: number;
  maxGreenMs: number;
  starvationMs: number;
  ackTimeoutMs: number;
  manualOverrideMs: number;
  maxManualOverrideMs: number;
}

export interface JunctionConfig extends JunctionTimings {
  id: string;
  name: string;
  directions: Direction[];
}

export type JunctionConfigInput = {
  id: string;
  name?: string;
  directions?: Direction[];
} & Partial<JunctionTimings>;

export const DEFAULT_TIMINGS: Readonly<JunctionTimings> = {
  minGreenMs: 8_000,
  maxGreenMs: 40_000,
  starvationMs: 60_000,
  ackTimeoutMs: 3_000,
  manualOverrideMs: 60_000,
  maxManualOverrideMs: 300_000,
};

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;

const LIMITS: Record<keyof JunctionTimings, [min: number, max: number]> = {
  minGreenMs: [1_000, 120_000],
  maxGreenMs: [5_000, 600_000],
  starvationMs: [5_000, 900_000],
  ackTimeoutMs: [250, 30_000],
  manualOverrideMs: [5_000, 3_600_000],
  maxManualOverrideMs: [5_000, 3_600_000],
};

function invalid(message: string): never {
  throw new DomainError('INVALID_CONFIG', message);
}

export function buildJunctionConfig(input: JunctionConfigInput): JunctionConfig {
  if (typeof input.id !== 'string' || !ID_PATTERN.test(input.id)) {
    invalid('id must be a lowercase slug, e.g. "junction-b"');
  }

  const requested = input.directions ?? [...DIRECTIONS];
  const unique = new Set(requested);
  if (unique.size !== requested.length) invalid('directions must not repeat');
  for (const d of unique) {
    if (!DIRECTIONS.includes(d)) invalid(`unknown direction "${String(d)}"`);
  }
  const axes = new Set([...unique].map((d) => PHASE_OF[d]));
  if (axes.size < 2) {
    invalid('a junction needs at least one approach on each axis (NORTH/SOUTH and EAST/WEST)');
  }

  const timings = { ...DEFAULT_TIMINGS };
  for (const key of Object.keys(LIMITS) as (keyof JunctionTimings)[]) {
    const value = input[key];
    if (value === undefined) continue;
    const [min, max] = LIMITS[key];
    if (!Number.isInteger(value) || value < min || value > max) {
      invalid(`${key} must be an integer between ${min} and ${max}`);
    }
    timings[key] = value;
  }
  if (timings.minGreenMs > timings.maxGreenMs) invalid('minGreenMs cannot exceed maxGreenMs');
  if (timings.manualOverrideMs > timings.maxManualOverrideMs) {
    invalid('manualOverrideMs cannot exceed maxManualOverrideMs');
  }

  const name = input.name?.trim();
  return {
    id: input.id,
    name: name ? name.slice(0, 80) : input.id,
    // canonical order so two configs with the same approaches compare equal
    directions: DIRECTIONS.filter((d) => unique.has(d)),
    ...timings,
  };
}
