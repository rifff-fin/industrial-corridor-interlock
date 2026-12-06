import { envFlag, loadEnv } from '../env.js';
import { createPool } from './db.js';
import { migrate } from './migrations.js';

loadEnv();
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set (copy .env.example to .env)');
  process.exit(1);
}

const pool = createPool({ url, ssl: envFlag('DB_SSL'), connectionLimit: 1 });
try {
  const applied = await migrate(pool);
  console.log(applied.length ? `applied migrations: ${applied.join(', ')}` : 'schema is up to date');
} finally {
  await pool.end();
}
