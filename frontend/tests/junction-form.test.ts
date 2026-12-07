import { describe, expect, it } from 'vitest';
import { DEFAULT_FORM, nameFromId, suggestId, validateJunctionForm, type JunctionFormValues } from '../src/lib/junctionForm';

const form = (patch: Partial<JunctionFormValues> = {}): JunctionFormValues => ({ id: 'junction-b', name: '', ...DEFAULT_FORM, ...patch });

describe('junction form', () => {
  it('builds the API body with milliseconds and a derived name', () => {
    const { body, errors } = validateJunctionForm(form({ directions: ['EAST', 'NORTH', 'SOUTH'] }), ['junction-a']);
    expect(errors).toEqual({});
    expect(body).toEqual({
      id: 'junction-b',
      name: 'Junction B',
      directions: ['NORTH', 'SOUTH', 'EAST'],
      min_green_ms: 8000,
      max_green_ms: 40000,
      starvation_ms: 60000,
      ack_timeout_ms: 3000,
      manual_override_ms: 60000,
    });
  });

  it.each([
    [{ id: 'Junction B' }, 'id'],
    [{ id: '' }, 'id'],
    [{ id: 'junction-a' }, 'id'],
    [{ directions: ['NORTH', 'SOUTH'] }, 'directions'],
    [{ minGreenS: '0' }, 'minGreenS'],
    [{ minGreenS: '7.5' }, 'minGreenS'],
    [{ minGreenS: '30', maxGreenS: '20' }, 'maxGreenS'],
    [{ ackTimeoutMs: '100' }, 'ackTimeoutMs'],
    [{ manualHoldS: '301' }, 'manualHoldS'],
  ] as [Partial<JunctionFormValues>, keyof JunctionFormValues][])('rejects %j', (patch, field) => {
    const { body, errors } = validateJunctionForm(form(patch), ['junction-a']);
    expect(body).toBeNull();
    expect(errors[field]).toBeTruthy();
  });

  it('suggests the next free id and a readable name', () => {
    expect(suggestId(['junction-a'])).toBe('junction-b');
    expect(suggestId(['junction-a', 'junction-b', 'junction-d'])).toBe('junction-c');
    expect(nameFromId('dock-4-tee')).toBe('Dock 4 Tee');
  });
});
