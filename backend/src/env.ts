import { existsSync } from 'node:fs';

// Reads backend/.env if present; real environment variables always win.
export function loadEnv(path = '.env'): void {
  if (existsSync(path)) process.loadEnvFile(path);
}

export function envFlag(name: string): boolean | undefined {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return undefined;
  return raw === '1' || raw === 'true' || raw === 'yes';
}
