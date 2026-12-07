import mysql, { type Pool, type PoolOptions } from 'mysql2/promise';

export interface DbSettings {
  url: string;
  ssl?: boolean;
  connectionLimit?: number;
}

export function connectionOptions({ url, ssl, connectionLimit = 10 }: DbSettings): PoolOptions {
  const parsed = new URL(url);
  if (parsed.protocol !== 'mysql:') throw new Error('database url must start with mysql://');

  // TiDB Cloud only accepts TLS connections; anything else can opt in with DB_SSL=true.
  const useSsl = ssl ?? /\.tidbcloud\.com$/i.test(parsed.hostname);
  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: decodeURIComponent(parsed.pathname.replace(/^\//, '')) || undefined,
    connectionLimit,
    waitForConnections: true,
    // Keeps idle pooled connections from being silently dropped (TiDB Cloud recommends it).
    enableKeepAlive: true,
    keepAliveInitialDelay: 10_000,
    supportBigNumbers: true,
    timezone: 'Z',
    ...(useSsl ? { ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true } } : {}),
  };
}

export function createPool(settings: DbSettings): Pool {
  return mysql.createPool(connectionOptions(settings));
}

export function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'ER_DUP_ENTRY';
}

// mysql2 hands JSON columns back already parsed on MySQL, but some servers send strings.
export function fromJson<T>(value: unknown): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}
