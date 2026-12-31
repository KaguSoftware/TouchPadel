import { describe, expect, it } from 'vitest';
import { coachAppState } from '../coachAppState';

const base = { staff: 'guest', coach: 'coach', stamped: true, playing: false } as const;

describe('coachAppState', () => {
  it('gives a coach their own app, stamped or not', () => {
    expect(coachAppState(base)).toBe('coach');
    expect(coachAppState({ ...base, stamped: false })).toBe('coach');
  });

  it('gives the player’s app to a coach who switched to playing', () => {
    expect(coachAppState({ ...base, playing: true })).toBe('player');
    // Also when coach_me never loaded: the error page offers it.
    expect(coachAppState({ ...base, coach: 'error', playing: true })).toBe('player');
  });

  it('leaves staff who coach where they were (C-27)', () => {
    expect(coachAppState({ ...base, staff: 'staff' })).toBe('player');
  });

  it('waits, or says it failed, only for an account that coaches', () => {
    expect(coachAppState({ ...base, coach: 'pending' })).toBe('loading');
    expect(coachAppState({ ...base, coach: 'error' })).toBe('error');
    expect(coachAppState({ ...base, coach: 'pending', stamped: false })).toBe('player');
    expect(coachAppState({ ...base, coach: 'error', stamped: false })).toBe('player');
  });

  it('is the player’s app for a guest and a retired coach, whatever the stamp says', () => {
    for (const coach of ['none', 'guest', 'retired'] as const) {
      expect(coachAppState({ ...base, coach })).toBe('player');
    }
  });
});
