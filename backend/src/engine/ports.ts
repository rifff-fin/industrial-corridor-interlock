import {
  PHASE_OF,
  type AuditRecord,
  type AuditType,
  type ControllerCommand,
  type Direction,
  type JunctionConfig,
  type JunctionState,
  type Mode,
  type Phase,
} from '../domain/index.js';

export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

export interface StoredJunction {
  config: JunctionConfig;
  state: JunctionState;
}

export interface Commit {
  junctionId: string;
  expectedVersion: number;
  state: JunctionState;
  audit: AuditRecord[];
  eventId?: string;
}

// Persistence port. `commit` must be atomic: state, audit rows and the processed event id
// land together or not at all, and only if the stored version still equals expectedVersion.
export interface JunctionStore {
  loadAll(): Promise<StoredJunction[]>;
  create(config: JunctionConfig, state: JunctionState, audit: AuditRecord[]): Promise<void>;
  commit(commit: Commit): Promise<void>;
  appendAudit(records: AuditRecord[]): Promise<void>;
  hasEvent(eventId: string): Promise<boolean>;
}

export interface StoredAuditRecord extends AuditRecord {
  id: number;
}

export interface HistoryFilter {
  types?: AuditType[];
  mode?: Mode;
  direction?: Direction; // also matches junction-wide rows for that direction's phase
  phase?: Phase;
  since?: number;
  until?: number;
  beforeId?: number;
  limit?: number;
}

export const HISTORY_MAX_LIMIT = 500;

// Read side of the audit log. Deliberately separate: the engine never reads history.
export interface AuditReader {
  history(junctionId: string, filter?: HistoryFilter): Promise<StoredAuditRecord[]>;
}

export function matchesHistoryFilter(r: StoredAuditRecord, f: HistoryFilter): boolean {
  if (f.types?.length && !f.types.includes(r.type)) return false;
  if (f.mode && r.mode !== f.mode) return false;
  if (f.phase && r.phase !== f.phase) return false;
  if (f.direction && r.direction !== f.direction && !(r.direction === null && r.phase === PHASE_OF[f.direction])) {
    return false;
  }
  if (f.since !== undefined && r.at < f.since) return false;
  if (f.until !== undefined && r.at > f.until) return false;
  if (f.beforeId !== undefined && r.id >= f.beforeId) return false;
  return true;
}

// Outbound side of the PLC link. Fire-and-forget: replies come back as feedback inputs.
export interface SignalController {
  send(command: ControllerCommand): void;
  // Ask for an unsolicited status report (used after a restart to cross-check `actual`).
  requestStatus?(junctionId: string): void;
}

export class DuplicateEventError extends Error {
  constructor(readonly eventId: string) {
    super(`event ${eventId} already processed`);
    this.name = 'DuplicateEventError';
  }
}

export class VersionConflictError extends Error {
  constructor(readonly junctionId: string, readonly expected: number) {
    super(`junction ${junctionId} is no longer at version ${expected}`);
    this.name = 'VersionConflictError';
  }
}

export class JunctionExistsError extends Error {
  constructor(readonly junctionId: string) {
    super(`junction ${junctionId} already exists`);
    this.name = 'JunctionExistsError';
  }
}
