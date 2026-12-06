import type { Pool, RowDataPacket } from 'mysql2/promise';

// Kept to plain MySQL 8 DDL that TiDB also accepts: no triggers, no stored procedures.
// `/*T! ... */` is read by TiDB only; MySQL sees an ordinary comment.
const MIGRATIONS: { version: number; name: string; statements: string[] }[] = [
  {
    version: 1,
    name: 'junctions, state snapshots, audit log, processed events',
    statements: [
      `CREATE TABLE IF NOT EXISTS junctions (
        id          VARCHAR(48)  NOT NULL,
        name        VARCHAR(80)  NOT NULL,
        config      JSON         NOT NULL,
        created_at  BIGINT       NOT NULL,
        PRIMARY KEY (id)
      )`,
      // `state` is the full snapshot the engine restores from. The other columns are
      // projections of it, for people querying the database directly.
      `CREATE TABLE IF NOT EXISTS junction_state (
        junction_id        VARCHAR(48)  NOT NULL,
        version            BIGINT       NOT NULL,
        mode               VARCHAR(16)  NOT NULL,
        desired_state      VARCHAR(16)  NOT NULL,
        actual_state       VARCHAR(16)  NULL,
        controller_status  VARCHAR(8)   NOT NULL,
        pending_command_id VARCHAR(64)  NULL,
        queue_north        INT UNSIGNED NOT NULL DEFAULT 0,
        queue_south        INT UNSIGNED NOT NULL DEFAULT 0,
        queue_east         INT UNSIGNED NOT NULL DEFAULT 0,
        queue_west         INT UNSIGNED NOT NULL DEFAULT 0,
        state              JSON         NOT NULL,
        updated_at         BIGINT       NOT NULL,
        PRIMARY KEY (junction_id),
        CONSTRAINT fk_state_junction FOREIGN KEY (junction_id) REFERENCES junctions (id)
      )`,
      // Append-only: the application never updates or deletes rows here.
      `CREATE TABLE IF NOT EXISTS audit_log (
        id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        junction_id VARCHAR(48)  NOT NULL,
        at          BIGINT       NOT NULL,
        type        VARCHAR(32)  NOT NULL,
        mode        VARCHAR(16)  NOT NULL,
        direction   VARCHAR(8)   NULL,
        phase       VARCHAR(4)   NULL,
        message     VARCHAR(500) NOT NULL,
        data        JSON         NOT NULL,
        PRIMARY KEY (id),
        KEY idx_audit_junction_time (junction_id, at),
        KEY idx_audit_junction_type (junction_id, type, at)
      ) /*T![auto_id_cache] AUTO_ID_CACHE=1 */`,
      `CREATE TABLE IF NOT EXISTS processed_events (
        event_id     VARCHAR(100) NOT NULL,
        junction_id  VARCHAR(48)  NOT NULL,
        processed_at BIGINT       NOT NULL,
        PRIMARY KEY (event_id),
        KEY idx_events_junction (junction_id, processed_at)
      )`,
    ],
  },
];

export const LATEST_SCHEMA_VERSION = Math.max(...MIGRATIONS.map((m) => m.version));

export async function migrate(pool: Pool): Promise<number[]> {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    INT          NOT NULL,
    name       VARCHAR(100) NOT NULL,
    applied_at BIGINT       NOT NULL,
    PRIMARY KEY (version)
  )`);
  const [rows] = await pool.query<RowDataPacket[]>('SELECT version FROM schema_migrations');
  const done = new Set(rows.map((r) => Number(r.version)));

  const applied: number[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.version)) continue;
    // DDL auto-commits in MySQL; IF NOT EXISTS makes a half-applied run safe to repeat.
    for (const sql of m.statements) await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)', [
      m.version,
      m.name,
      Date.now(),
    ]);
    applied.push(m.version);
  }
  return applied;
}
