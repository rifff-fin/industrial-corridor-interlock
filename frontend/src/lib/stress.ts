import { PHASE_OF, type Direction, type JunctionView, type Phase, type TelemetryEvent } from '../api/types';
import { eventId, nextSequence, vehicleId } from './ids';

export interface StressStep {
  label: string;
  method: 'POST';
  path: string;
  body: unknown;
}

const otherAxis = (p: Phase): Phase => (p === 'NS' ? 'EW' : 'NS');

/**
 * Five requests meant to land within the same few milliseconds:
 *   1. a truck on the axis that currently has (or would get) green
 *   2. an emergency vehicle on the other axis, so it has to preempt through yellow and all-red
 *   3. an operator asking for manual green on the truck's axis, which conflicts with the emergency
 *   4. the emergency event again with the same event_id
 *   5. an ACK for a command that is no longer in flight
 * Whatever order they arrive in, the junction must end up serving the emergency, with exactly one
 * duplicate rejected and no conflicting signals at any point.
 */
export function planStressTest(j: JunctionView, operatorId: string): StressStep[] {
  const green = /^(?:GREEN|YELLOW)\((NS|EW)\)$/.exec(j.desired_state)?.[1] as Phase | undefined;
  const emergencyAxis: Phase = green ? otherAxis(green) : 'EW';
  const busyAxis = otherAxis(emergencyAxis);
  const on = (p: Phase) => j.directions.filter((d) => PHASE_OF[d] === p);

  const emergencyFrom = on(emergencyAxis)[0]!;
  const truckFrom = on(busyAxis).at(-1)!;
  const manualFor = on(busyAxis)[0]!;

  const arrival = (direction: Direction, type: TelemetryEvent['vehicle_type']): TelemetryEvent => ({
    event_id: eventId(),
    event_type: 'VEHICLE_ARRIVED',
    junction_id: j.id,
    vehicle_id: vehicleId(type),
    vehicle_type: type,
    direction,
    sequence_no: nextSequence(),
    timestamp: new Date().toISOString(),
  });

  const truck = arrival(truckFrom, 'TRUCK');
  const emergency = arrival(emergencyFrom, 'EMERGENCY');

  // Command ids are "<junction>-<n>". The first one has long been answered, unless it is the one in flight.
  const staleId = j.controller.pending_command?.id === `${j.id}-1` ? `${j.id}-0` : `${j.id}-1`;

  return [
    { label: `Truck ${truck.vehicle_id} arrives from ${truckFrom}`, method: 'POST', path: '/api/telemetry/events', body: truck },
    {
      label: `Emergency ${emergency.vehicle_id} arrives from ${emergencyFrom}`,
      method: 'POST',
      path: '/api/telemetry/events',
      body: emergency,
    },
    {
      label: `${operatorId} requests manual green for ${manualFor}`,
      method: 'POST',
      path: `/api/junctions/${encodeURIComponent(j.id)}/commands`,
      body: { command: 'MANUAL_GREEN_REQUEST', operator_id: operatorId, direction: manualFor, duration_seconds: 60 },
    },
    {
      label: `Same emergency event again (${emergency.event_id})`,
      method: 'POST',
      path: '/api/telemetry/events',
      body: { ...emergency },
    },
    {
      label: `Stale controller ACK for ${staleId}`,
      method: 'POST',
      path: '/api/controller/ack',
      body: { junction_id: j.id, status: 'ACK', command_id: staleId },
    },
  ];
}

/** The short code a response is summarised by in the results table. */
export function responseCode(body: unknown): string {
  const b = (body ?? {}) as { code?: unknown; delivery?: unknown; error?: { code?: unknown } };
  if (typeof b.code === 'string') return b.code;
  if (typeof b.delivery === 'string') return `DELIVERED_${b.delivery}`;
  if (typeof b.error?.code === 'string') return b.error.code;
  return '—';
}
