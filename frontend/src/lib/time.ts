import { useEffect, useState } from 'react';

/** Re-renders the calling component every `intervalMs` with the current client time. */
export function useNow(intervalMs = 250): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** 14:03:07 or 14:03:07.215 in local time. */
export function clockTime(input: string | number, withMs = false): string {
  const d = new Date(input);
  const base = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return withMs ? `${base}.${pad(d.getMilliseconds(), 3)}` : base;
}

/** Server-side deadline minus server-side "now" (client clock corrected by the measured skew). */
export function remainingMs(untilIso: string, now: number, skewMs: number): number {
  return Date.parse(untilIso) - (now + skewMs);
}

export function elapsedMs(sinceIso: string, now: number, skewMs: number): number {
  return now + skewMs - Date.parse(sinceIso);
}

/** 4.2 s below a minute, 1:05 above. */
export function seconds(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  return `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}`;
}
