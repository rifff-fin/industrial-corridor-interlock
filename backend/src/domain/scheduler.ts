import type { JunctionConfig } from './config.js';
import type { VehicleRecord } from './state.js';
import { PHASE_OF, PHASES, type Phase, type VehicleType } from './types.js';

// EMERGENCY never competes on score (it preempts), the weight is only shown for completeness.
export const PRIORITY: Readonly<Record<VehicleType, number>> = {
  EMERGENCY: 5,
  TRUCK: 3,
  FORKLIFT: 2,
  EMPLOYEE_VEHICLE: 1,
};

// score = 1.0*queue + 2.0*topPriority + 0.2*oldestWaitSeconds(capped 120) + (starving ? 1000 : 0)
export const WEIGHTS = { queue: 1, priority: 2, waitPerSecond: 0.2, starvation: 1000 } as const;
const WAIT_CAP_S = 120;

// A challenger has to beat the running phase by this much, so near-equal demand doesn't flap.
export const SWITCH_MARGIN = 2;

export interface PhaseScore {
  phase: Phase;
  queue: number;
  topPriority: number;
  oldestWaitS: number;
  starving: boolean;
  score: number;
}

export type SwitchReason = 'MAX_GREEN' | 'STARVATION' | 'GAP_OUT' | 'HIGHER_DEMAND';

const round2 = (n: number) => Math.round(n * 100) / 100;

export function scorePhase(
  phase: Phase,
  queued: readonly VehicleRecord[],
  now: number,
  config: Pick<JunctionConfig, 'starvationMs'>,
): PhaseScore {
  let queue = 0;
  let topPriority = 0;
  let oldest = Infinity;
  for (const v of queued) {
    if (PHASE_OF[v.direction] !== phase) continue;
    queue += 1;
    topPriority = Math.max(topPriority, PRIORITY[v.type]);
    oldest = Math.min(oldest, v.arrivedAt);
  }
  const waitMs = queue > 0 ? Math.max(0, now - oldest) : 0;
  const starving = queue > 0 && waitMs >= config.starvationMs;
  const score =
    WEIGHTS.queue * queue +
    WEIGHTS.priority * topPriority +
    WEIGHTS.waitPerSecond * Math.min(waitMs / 1000, WAIT_CAP_S) +
    (starving ? WEIGHTS.starvation : 0);

  return { phase, queue, topPriority, oldestWaitS: round2(waitMs / 1000), starving, score: round2(score) };
}

export function scoreAll(
  queued: readonly VehicleRecord[],
  now: number,
  config: Pick<JunctionConfig, 'starvationMs'>,
): PhaseScore[] {
  return PHASES.map((p) => scorePhase(p, queued, now, config));
}

// Highest score wins; ties go to whichever phase has been without green the longest, then fixed order.
function rank(scores: PhaseScore[], lastGreenEnded: Record<Phase, number>): PhaseScore[] {
  return [...scores].sort(
    (a, b) =>
      b.score - a.score ||
      lastGreenEnded[a.phase] - lastGreenEnded[b.phase] ||
      PHASES.indexOf(a.phase) - PHASES.indexOf(b.phase),
  );
}

export function pickPhase(
  scores: PhaseScore[],
  lastGreenEnded: Record<Phase, number>,
): Phase | null {
  return rank(scores.filter((s) => s.queue > 0), lastGreenEnded)[0]?.phase ?? null;
}

export function shouldSwitch(
  current: Phase,
  scores: PhaseScore[],
  greenForMs: number,
  lastGreenEnded: Record<Phase, number>,
  config: Pick<JunctionConfig, 'minGreenMs' | 'maxGreenMs'>,
): { to: Phase; reason: SwitchReason } | null {
  if (greenForMs < config.minGreenMs) return null;

  const challenger = rank(
    scores.filter((s) => s.phase !== current && s.queue > 0),
    lastGreenEnded,
  )[0];
  if (!challenger) return null;

  const running = scores.find((s) => s.phase === current);
  // The running phase is being served, so its own starvation bonus doesn't count here.
  const held = running ? running.score - (running.starving ? WEIGHTS.starvation : 0) : 0;

  if (greenForMs >= config.maxGreenMs) return { to: challenger.phase, reason: 'MAX_GREEN' };
  if (challenger.starving) return { to: challenger.phase, reason: 'STARVATION' };
  if (!running || running.queue === 0) return { to: challenger.phase, reason: 'GAP_OUT' };
  if (challenger.score > held + SWITCH_MARGIN) {
    return { to: challenger.phase, reason: 'HIGHER_DEMAND' };
  }
  return null;
}
