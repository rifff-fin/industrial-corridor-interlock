import { InvariantViolation } from './errors.js';
import {
  PHASE_OF,
  PHASES,
  type Direction,
  type Phase,
  type SignalHeads,
  type SignalState,
} from './types.js';

export const ALL_RED: SignalState = Object.freeze({ aspect: 'ALL_RED', phase: null });

export const green = (phase: Phase): SignalState => ({ aspect: 'GREEN', phase });
export const yellow = (phase: Phase): SignalState => ({ aspect: 'YELLOW', phase });

export function sameSignal(a: SignalState | null, b: SignalState | null): boolean {
  if (a === null || b === null) return a === b;
  return a.aspect === b.aspect && a.phase === b.phase;
}

export function label(s: SignalState | null): string {
  if (s === null) return 'UNKNOWN';
  return s.phase ? `${s.aspect}(${s.phase})` : s.aspect;
}

// GREEN(p) -> YELLOW(p) -> ALL_RED -> GREEN(any) is the only cycle allowed.
// From an unknown state the only thing we may ask for is ALL_RED (resync).
export function isLegalTransition(from: SignalState | null, to: SignalState): boolean {
  if (from === null) return to.aspect === 'ALL_RED';
  switch (from.aspect) {
    case 'GREEN':
      return to.aspect === 'YELLOW' && to.phase === from.phase;
    case 'YELLOW':
      return to.aspect === 'ALL_RED';
    case 'ALL_RED':
      return to.aspect === 'GREEN';
  }
}

export function assertLegalTransition(from: SignalState | null, to: SignalState): void {
  if (!isLegalTransition(from, to)) {
    throw new InvariantViolation(`illegal signal transition ${label(from)} -> ${label(to)}`);
  }
}

export function headsFor(state: SignalState, directions: readonly Direction[]): SignalHeads {
  const lit = state.aspect === 'GREEN' ? 'GREEN' : 'YELLOW';
  const heads: SignalHeads = {};
  for (const d of directions) {
    heads[d] = state.phase !== null && state.phase === PHASE_OF[d] ? lit : 'RED';
  }
  return heads;
}

// Stricter than "no two greens": an axis on YELLOW is still clearing traffic,
// so neither axis may show anything but RED while the other is GREEN or YELLOW.
export function hasConflict(heads: SignalHeads): boolean {
  const moving = (d: Direction) => heads[d] === 'GREEN' || heads[d] === 'YELLOW';
  return (moving('NORTH') || moving('SOUTH')) && (moving('EAST') || moving('WEST'));
}

const CANDIDATES: SignalState[] = [ALL_RED, ...PHASES.flatMap((p) => [green(p), yellow(p)])];

// Map a controller's per-direction report back to a junction state; null if it matches none.
export function interpretHeads(
  heads: SignalHeads,
  directions: readonly Direction[],
): SignalState | null {
  return (
    CANDIDATES.find((candidate) => {
      const expected = headsFor(candidate, directions);
      return directions.every((d) => expected[d] === heads[d]);
    }) ?? null
  );
}
