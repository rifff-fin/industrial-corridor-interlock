import { DIRECTIONS, PHASE_OF, type Direction, type NewJunction } from '../api/types';

// Mirrors the backend's checks (backend/src/domain/config.ts) so most mistakes are caught before
// the request; the server stays the authority and its 409/422 answers are shown as well.

export interface JunctionFormValues {
  id: string;
  name: string;
  directions: Direction[];
  minGreenS: string;
  maxGreenS: string;
  starvationS: string;
  ackTimeoutMs: string;
  manualHoldS: string;
}

export type FormErrors = Partial<Record<keyof JunctionFormValues, string>>;

export const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
const MAX_MANUAL_DEFAULT_S = 300; // backend default for max_manual_override_ms

export const DEFAULT_FORM: Omit<JunctionFormValues, 'id' | 'name'> = {
  directions: [...DIRECTIONS],
  minGreenS: '8',
  maxGreenS: '40',
  starvationS: '60',
  ackTimeoutMs: '3000',
  manualHoldS: '60',
};

/** junction-b, then junction-c ... skipping ids that already exist. */
export function suggestId(existing: readonly string[]): string {
  for (let c = 'a'.charCodeAt(0); c <= 'z'.charCodeAt(0); c++) {
    const id = `junction-${String.fromCharCode(c)}`;
    if (!existing.includes(id)) return id;
  }
  return `junction-${existing.length + 1}`;
}

/** "junction-b" -> "Junction B", "dock-4-tee" -> "Dock 4 Tee". */
export function nameFromId(id: string): string {
  return id
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function wholeNumber(raw: string, min: number, max: number, unit: string): [number | null, string | null] {
  const n = Number(raw);
  if (raw.trim() === '' || !Number.isInteger(n)) return [null, `whole number of ${unit}`];
  if (n < min || n > max) return [null, `${min}–${max} ${unit}`];
  return [n, null];
}

export function validateJunctionForm(v: JunctionFormValues, existing: readonly string[]): { body: NewJunction | null; errors: FormErrors } {
  const errors: FormErrors = {};
  const id = v.id.trim();

  if (!id) errors.id = 'required';
  else if (!ID_PATTERN.test(id)) errors.id = 'lowercase letters, digits and dashes, e.g. junction-b';
  else if (existing.includes(id)) errors.id = 'a junction with this id already exists';

  if (v.name.trim().length > 80) errors.name = 'at most 80 characters';

  const axes = new Set(v.directions.map((d) => PHASE_OF[d]));
  if (!axes.has('NS') || !axes.has('EW')) errors.directions = 'needs at least one approach on each axis (N/S and E/W)';

  const [minGreen, e1] = wholeNumber(v.minGreenS, 1, 120, 's');
  const [maxGreen, e2] = wholeNumber(v.maxGreenS, 5, 600, 's');
  const [starvation, e3] = wholeNumber(v.starvationS, 5, 900, 's');
  const [ackTimeout, e4] = wholeNumber(v.ackTimeoutMs, 250, 30_000, 'ms');
  const [manualHold, e5] = wholeNumber(v.manualHoldS, 5, MAX_MANUAL_DEFAULT_S, 's');
  if (e1) errors.minGreenS = e1;
  if (e2) errors.maxGreenS = e2;
  if (e3) errors.starvationS = e3;
  if (e4) errors.ackTimeoutMs = e4;
  if (e5) errors.manualHoldS = e5;
  if (minGreen !== null && maxGreen !== null && minGreen > maxGreen) errors.maxGreenS = 'must not be below minimum green';

  if (Object.keys(errors).length > 0) return { body: null, errors };

  return {
    body: {
      id,
      name: v.name.trim() || nameFromId(id),
      // keep the canonical N, S, E, W order whatever order the boxes were ticked in
      directions: DIRECTIONS.filter((d) => v.directions.includes(d)),
      min_green_ms: minGreen! * 1000,
      max_green_ms: maxGreen! * 1000,
      starvation_ms: starvation! * 1000,
      ack_timeout_ms: ackTimeout!,
      manual_override_ms: manualHold! * 1000,
    },
    errors,
  };
}
