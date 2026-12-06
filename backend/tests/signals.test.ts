import { describe, expect, it } from 'vitest';
import {
  ALL_RED,
  buildJunctionConfig,
  DomainError,
  green,
  hasConflict,
  headsFor,
  interpretHeads,
  isLegalTransition,
  yellow,
} from '../src/domain/index.js';

describe('signal transitions', () => {
  it('allows only the GREEN -> YELLOW -> ALL_RED -> GREEN cycle', () => {
    expect(isLegalTransition(green('NS'), yellow('NS'))).toBe(true);
    expect(isLegalTransition(yellow('NS'), ALL_RED)).toBe(true);
    expect(isLegalTransition(ALL_RED, green('EW'))).toBe(true);
    expect(isLegalTransition(ALL_RED, green('NS'))).toBe(true);
  });

  it.each([
    ['GREEN -> GREEN (other phase)', green('NS'), green('EW')],
    ['GREEN -> GREEN (same phase)', green('NS'), green('NS')],
    ['GREEN -> ALL_RED (skips yellow)', green('NS'), ALL_RED],
    ['GREEN -> YELLOW of the other phase', green('NS'), yellow('EW')],
    ['YELLOW -> GREEN', yellow('EW'), green('EW')],
    ['ALL_RED -> YELLOW', ALL_RED, yellow('NS')],
    ['ALL_RED -> ALL_RED', ALL_RED, ALL_RED],
  ])('rejects %s', (_name, from, to) => {
    expect(isLegalTransition(from, to)).toBe(false);
  });

  it('only allows ALL_RED from an unknown state', () => {
    expect(isLegalTransition(null, ALL_RED)).toBe(true);
    expect(isLegalTransition(null, green('NS'))).toBe(false);
  });
});

describe('signal heads', () => {
  const four = ['NORTH', 'SOUTH', 'EAST', 'WEST'] as const;

  it('lights both approaches of the phase and holds the rest at red', () => {
    expect(headsFor(green('NS'), four)).toEqual({ NORTH: 'GREEN', SOUTH: 'GREEN', EAST: 'RED', WEST: 'RED' });
    expect(headsFor(yellow('EW'), four)).toEqual({ NORTH: 'RED', SOUTH: 'RED', EAST: 'YELLOW', WEST: 'YELLOW' });
    expect(headsFor(ALL_RED, four)).toEqual({ NORTH: 'RED', SOUTH: 'RED', EAST: 'RED', WEST: 'RED' });
  });

  it('flags any overlap of moving traffic across the two axes', () => {
    expect(hasConflict({ NORTH: 'GREEN', EAST: 'GREEN' })).toBe(true);
    expect(hasConflict({ SOUTH: 'YELLOW', WEST: 'GREEN' })).toBe(true);
    expect(hasConflict({ NORTH: 'GREEN', SOUTH: 'GREEN', EAST: 'RED', WEST: 'RED' })).toBe(false);
  });

  it('maps a controller report back to a junction state', () => {
    expect(interpretHeads({ NORTH: 'RED', SOUTH: 'RED', EAST: 'GREEN', WEST: 'GREEN' }, four)).toEqual(green('EW'));
    expect(interpretHeads({ NORTH: 'GREEN', SOUTH: 'RED', EAST: 'RED', WEST: 'RED' }, four)).toBeNull();
  });

  it('works for a T-junction without a WEST approach', () => {
    const t = ['NORTH', 'SOUTH', 'EAST'] as const;
    expect(headsFor(green('EW'), t)).toEqual({ NORTH: 'RED', SOUTH: 'RED', EAST: 'GREEN' });
    expect(interpretHeads({ NORTH: 'RED', SOUTH: 'RED', EAST: 'YELLOW' }, t)).toEqual(yellow('EW'));
  });
});

describe('junction config', () => {
  it('fills in defaults and keeps directions in a canonical order', () => {
    const config = buildJunctionConfig({ id: 'junction-b', directions: ['WEST', 'NORTH', 'EAST'] });
    expect(config.directions).toEqual(['NORTH', 'EAST', 'WEST']);
    expect(config.name).toBe('junction-b');
    expect(config.minGreenMs).toBeGreaterThan(0);
  });

  it.each([
    [{ id: 'Junction A' }, 'id'],
    [{ id: 'j', directions: ['NORTH', 'SOUTH'] }, 'each axis'],
    [{ id: 'j', directions: ['NORTH', 'NORTH', 'EAST'] }, 'repeat'],
    [{ id: 'j', minGreenMs: 50_000, maxGreenMs: 20_000 }, 'minGreenMs'],
    [{ id: 'j', ackTimeoutMs: 10 }, 'ackTimeoutMs'],
  ] as const)('rejects %j', (input, hint) => {
    expect(() => buildJunctionConfig(input as never)).toThrow(DomainError);
    expect(() => buildJunctionConfig(input as never)).toThrow(hint);
  });
});
