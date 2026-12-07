import { describe, expect, it } from 'vitest';
import { connectionOptions } from '../src/persistence/index.js';

// How DATABASE_URL turns into mysql2 pool settings. No database needed.
describe('connection options from DATABASE_URL', () => {
  it('turns TLS on by itself for TiDB Cloud and reads the TiDB-style user name', () => {
    const o = connectionOptions({ url: 'mysql://2abc123.root:secret@gateway01.ap-southeast-1.prod.aws.tidbcloud.com:4000/interlock' });
    expect(o.host).toBe('gateway01.ap-southeast-1.prod.aws.tidbcloud.com');
    expect(o.port).toBe(4000);
    expect(o.user).toBe('2abc123.root');
    expect(o.database).toBe('interlock');
    expect(o.ssl).toEqual({ minVersion: 'TLSv1.2', rejectUnauthorized: true });
  });

  it('leaves TLS off for other hosts unless DB_SSL asks for it', () => {
    expect(connectionOptions({ url: 'mysql://root:pw@127.0.0.1:3306/interlock' }).ssl).toBeUndefined();
    expect(connectionOptions({ url: 'mysql://root:pw@db.internal/interlock', ssl: true }).ssl).toBeDefined();
    expect(connectionOptions({ url: 'mysql://u:p@x.tidbcloud.com:4000/db', ssl: false }).ssl).toBeUndefined();
  });

  it('decodes a percent-encoded password', () => {
    // a password containing @ # / must be written as %40 %23 %2F in the URL
    expect(connectionOptions({ url: 'mysql://root:p%40ss%23w%2Frd@127.0.0.1/interlock' }).password).toBe('p@ss#w/rd');
  });

  it('defaults the port and keeps idle connections alive', () => {
    const o = connectionOptions({ url: 'mysql://root@127.0.0.1/interlock' });
    expect(o.port).toBe(3306);
    expect(o.password).toBe('');
    expect(o.enableKeepAlive).toBe(true);
  });

  it('refuses anything that is not a mysql:// URL', () => {
    expect(() => connectionOptions({ url: 'postgres://u:p@h/db' })).toThrow(/mysql:\/\//);
  });
});
