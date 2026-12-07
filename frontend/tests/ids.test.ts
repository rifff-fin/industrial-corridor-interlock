import { describe, expect, it } from 'vitest';
import { eventId, nextSequence, vehicleId } from '../src/lib/ids';
import { seconds } from '../src/lib/time';

describe('event numbering', () => {
  it('never repeats or goes backwards, even within one millisecond or if the clock steps back', () => {
    const t = 1_800_000_000_000;
    const seen = [nextSequence(t), nextSequence(t), nextSequence(t), nextSequence(t - 5_000), nextSequence(t + 10)];
    for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThan(seen[i - 1]!);
  });

  it('produces ids the API accepts', () => {
    expect(vehicleId('TRUCK')).toMatch(/^TRK-[0-9A-Z]{4}$/);
    const ids = new Set(Array.from({ length: 200 }, eventId));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id.length).toBeLessThanOrEqual(100);
  });
});

describe('durations', () => {
  it('formats seconds and minutes', () => {
    expect(seconds(4_230)).toBe('4.2 s');
    expect(seconds(-50)).toBe('0.0 s');
    expect(seconds(65_000)).toBe('1:05');
  });
});
