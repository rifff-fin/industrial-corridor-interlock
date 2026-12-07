import type { VehicleType } from '../api/types';
import { TYPE_SHORT } from './labels';

// The console stands in for the corridor sensors, so it has to number events the way a device would.

let lastSequence = 0;

/**
 * sequence_no for the next event. The backend treats anything at or below a vehicle's last seen number
 * as stale, so this only ever goes up: a millisecond clock, bumped when two events share a millisecond.
 * That also stays ahead of vehicles created elsewhere (api.http, other consoles) that start at 1.
 */
export function nextSequence(now = Date.now()): number {
  lastSequence = Math.max(now, lastSequence + 1);
  return lastSequence;
}

const token = (length: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (b) => (b % 36).toString(36))
    .join('')
    .toUpperCase();

export function vehicleId(type: VehicleType): string {
  return `${TYPE_SHORT[type]}-${token(4)}`;
}

export function eventId(): string {
  return `ui-${Date.now().toString(36)}-${token(6).toLowerCase()}`;
}
