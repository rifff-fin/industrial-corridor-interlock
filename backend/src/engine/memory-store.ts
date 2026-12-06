import type { AuditRecord, JunctionConfig, JunctionState } from '../domain/index.js';
import {
  DuplicateEventError,
  HISTORY_MAX_LIMIT,
  JunctionExistsError,
  matchesHistoryFilter,
  VersionConflictError,
  type AuditReader,
  type Commit,
  type HistoryFilter,
  type JunctionStore,
  type StoredAuditRecord,
  type StoredJunction,
} from './ports.js';

// Same contract as the MySQL store, used by tests and for running without a database.
export class MemoryStore implements JunctionStore, AuditReader {
  readonly junctions = new Map<string, StoredJunction>();
  readonly audit: StoredAuditRecord[] = [];
  readonly events = new Set<string>();
  #nextId = 1;

  async loadAll(): Promise<StoredJunction[]> {
    return [...this.junctions.values()].map((j) => structuredClone(j));
  }

  async create(config: JunctionConfig, state: JunctionState, audit: AuditRecord[]): Promise<void> {
    if (this.junctions.has(config.id)) throw new JunctionExistsError(config.id);
    this.junctions.set(config.id, structuredClone({ config, state }));
    this.#append(audit);
  }

  async commit(c: Commit): Promise<void> {
    const stored = this.junctions.get(c.junctionId);
    if (!stored || stored.state.version !== c.expectedVersion) {
      throw new VersionConflictError(c.junctionId, c.expectedVersion);
    }
    if (c.eventId !== undefined && this.events.has(c.eventId)) {
      throw new DuplicateEventError(c.eventId);
    }
    stored.state = structuredClone(c.state);
    this.#append(c.audit);
    if (c.eventId !== undefined) this.events.add(c.eventId);
  }

  async appendAudit(records: AuditRecord[]): Promise<void> {
    this.#append(records);
  }

  async hasEvent(eventId: string): Promise<boolean> {
    return this.events.has(eventId);
  }

  async history(junctionId: string, filter: HistoryFilter = {}): Promise<StoredAuditRecord[]> {
    const limit = Math.min(Math.max(filter.limit ?? 100, 1), HISTORY_MAX_LIMIT);
    return this.audit
      .filter((r) => r.junctionId === junctionId && matchesHistoryFilter(r, filter))
      .sort((a, b) => b.at - a.at || b.id - a.id)
      .slice(0, limit)
      .map((r) => structuredClone(r));
  }

  #append(records: AuditRecord[]): void {
    for (const r of records) this.audit.push({ ...structuredClone(r), id: this.#nextId++ });
  }
}
