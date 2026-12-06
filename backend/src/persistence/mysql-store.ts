import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import {
  DIRECTIONS,
  label,
  PHASE_OF,
  queueCounts,
  type AuditRecord,
  type JunctionConfig,
  type JunctionState,
} from '../domain/index.js';
import {
  DuplicateEventError,
  HISTORY_MAX_LIMIT,
  JunctionExistsError,
  VersionConflictError,
  type AuditReader,
  type Commit,
  type HistoryFilter,
  type JunctionStore,
  type StoredAuditRecord,
  type StoredJunction,
} from '../engine/index.js';
import { fromJson, isDuplicateKey } from './db.js';

type Queryable = Pool | PoolConnection;

export class MysqlStore implements JunctionStore, AuditReader {
  constructor(private readonly pool: Pool) {}

  async loadAll(): Promise<StoredJunction[]> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT j.config, s.state
         FROM junctions j
         JOIN junction_state s ON s.junction_id = j.id
        ORDER BY j.created_at, j.id`,
    );
    return rows.map((r) => ({
      config: fromJson<JunctionConfig>(r.config),
      state: fromJson<JunctionState>(r.state),
    }));
  }

  async create(config: JunctionConfig, state: JunctionState, audit: AuditRecord[]): Promise<void> {
    await this.#transaction(async (conn) => {
      try {
        await conn.query('INSERT INTO junctions (id, name, config, created_at) VALUES (?, ?, ?, ?)', [
          config.id,
          config.name,
          JSON.stringify(config),
          audit[0]?.at ?? Date.now(),
        ]);
      } catch (err) {
        if (isDuplicateKey(err)) throw new JunctionExistsError(config.id);
        throw err;
      }
      const p = project(state);
      await conn.query(
        `INSERT INTO junction_state
           (junction_id, version, mode, desired_state, actual_state, controller_status, pending_command_id,
            queue_north, queue_south, queue_east, queue_west, state, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [config.id, state.version, ...p],
      );
      await insertAudit(conn, audit);
    });
  }

  async commit(c: Commit): Promise<void> {
    await this.#transaction(async (conn) => {
      if (c.eventId !== undefined) {
        try {
          await conn.query('INSERT INTO processed_events (event_id, junction_id, processed_at) VALUES (?, ?, ?)', [
            c.eventId,
            c.junctionId,
            Date.now(),
          ]);
        } catch (err) {
          if (isDuplicateKey(err)) throw new DuplicateEventError(c.eventId);
          throw err;
        }
      }

      // Optimistic lock: only lands if nobody else moved this junction since we read it.
      const [result] = await conn.query<ResultSetHeader>(
        `UPDATE junction_state
            SET version = ?, mode = ?, desired_state = ?, actual_state = ?, controller_status = ?,
                pending_command_id = ?, queue_north = ?, queue_south = ?, queue_east = ?, queue_west = ?,
                state = ?, updated_at = ?
          WHERE junction_id = ? AND version = ?`,
        [c.state.version, ...project(c.state), c.junctionId, c.expectedVersion],
      );
      if (result.affectedRows !== 1) throw new VersionConflictError(c.junctionId, c.expectedVersion);

      await insertAudit(conn, c.audit);
    });
  }

  async appendAudit(records: AuditRecord[]): Promise<void> {
    await insertAudit(this.pool, records);
  }

  async hasEvent(eventId: string): Promise<boolean> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT 1 FROM processed_events WHERE event_id = ? LIMIT 1',
      [eventId],
    );
    return rows.length > 0;
  }

  async history(junctionId: string, filter: HistoryFilter = {}): Promise<StoredAuditRecord[]> {
    const where = ['junction_id = ?'];
    const params: unknown[] = [junctionId];

    if (filter.types?.length) {
      where.push(`type IN (${filter.types.map(() => '?').join(', ')})`);
      params.push(...filter.types);
    }
    if (filter.mode) {
      where.push('mode = ?');
      params.push(filter.mode);
    }
    if (filter.phase) {
      where.push('phase = ?');
      params.push(filter.phase);
    }
    if (filter.direction) {
      where.push('(direction = ? OR (direction IS NULL AND phase = ?))');
      params.push(filter.direction, PHASE_OF[filter.direction]);
    }
    if (filter.since !== undefined) {
      where.push('at >= ?');
      params.push(filter.since);
    }
    if (filter.until !== undefined) {
      where.push('at <= ?');
      params.push(filter.until);
    }
    if (filter.beforeId !== undefined) {
      where.push('id < ?');
      params.push(filter.beforeId);
    }
    const limit = Math.min(Math.max(Math.trunc(filter.limit ?? 100), 1), HISTORY_MAX_LIMIT);

    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT id, junction_id, at, type, mode, direction, phase, message, data
         FROM audit_log
        WHERE ${where.join(' AND ')}
        ORDER BY at DESC, id DESC
        LIMIT ${limit}`,
      params,
    );
    return rows.map((r) => ({
      id: Number(r.id),
      junctionId: r.junction_id,
      at: Number(r.at),
      type: r.type,
      mode: r.mode,
      direction: r.direction ?? null,
      phase: r.phase ?? null,
      message: r.message,
      data: fromJson<Record<string, unknown>>(r.data),
    }));
  }

  async #transaction<T>(work: (conn: PoolConnection) => Promise<T>): Promise<T> {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const result = await work(conn);
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback().catch(() => undefined);
      throw err;
    } finally {
      conn.release();
    }
  }
}

// Columns after junction_id/version, in the order both the INSERT and UPDATE use them.
function project(state: JunctionState): unknown[] {
  const q = queueCounts(state, DIRECTIONS);
  return [
    state.mode,
    label(state.desired),
    state.actual ? label(state.actual) : null,
    state.controller,
    state.pending?.id ?? null,
    q.NORTH,
    q.SOUTH,
    q.EAST,
    q.WEST,
    JSON.stringify(state),
    Date.now(),
  ];
}

async function insertAudit(db: Queryable, records: AuditRecord[]): Promise<void> {
  if (records.length === 0) return;
  await db.query(
    'INSERT INTO audit_log (junction_id, at, type, mode, direction, phase, message, data) VALUES ?',
    [
      records.map((r) => [
        r.junctionId,
        r.at,
        r.type,
        r.mode,
        r.direction,
        r.phase,
        r.message.slice(0, 500),
        JSON.stringify(r.data),
      ]),
    ],
  );
}
