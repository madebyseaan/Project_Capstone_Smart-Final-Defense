/**
 * atlas-effective-load-state.test.ts — guardrail for contradictory ATLAS
 * effective teaching-load payloads.
 *
 * Incident 2026-12-07: ATLAS returned `source.state = "EMPTY"` together with
 * 128 published assignments for SY 2026-2027. SMART took the flag literally,
 * skipped mapping the load, and mass-archived the year's ClassAssignments.
 *
 * `resolveEffectiveLoadState` now normalizes a contradictory payload to
 * POPULATED so the assignment list, not the stale flag, drives every mapping
 * and archive decision (global sync and teacher-login sync share this rule).
 */

import { describe, it, expect } from 'vitest';
import { resolveEffectiveLoadState } from '../lib/sync/effectiveLoadState';

describe('resolveEffectiveLoadState', () => {
  it('keeps a genuine EMPTY payload empty', () => {
    const resolution = resolveEffectiveLoadState('EMPTY', 0);
    expect(resolution.state).toBe('EMPTY');
    expect(resolution.contradictory).toBe(false);
    expect(resolution.assignmentCount).toBe(0);
  });

  it('normalizes EMPTY with published assignments to POPULATED (incident payload)', () => {
    const resolution = resolveEffectiveLoadState('EMPTY', 128);
    expect(resolution.state).toBe('POPULATED');
    expect(resolution.contradictory).toBe(true);
    expect(resolution.rawState).toBe('EMPTY');
    expect(resolution.assignmentCount).toBe(128);
  });

  it('keeps a POPULATED payload populated', () => {
    const resolution = resolveEffectiveLoadState('POPULATED', 128);
    expect(resolution.state).toBe('POPULATED');
    expect(resolution.contradictory).toBe(false);
  });

  it('trusts the POPULATED flag even when the list is empty', () => {
    const resolution = resolveEffectiveLoadState('POPULATED', 0);
    expect(resolution.state).toBe('POPULATED');
    expect(resolution.contradictory).toBe(false);
  });

  it('treats a missing state with assignments as a contradiction', () => {
    const resolution = resolveEffectiveLoadState(undefined, 3);
    expect(resolution.state).toBe('POPULATED');
    expect(resolution.contradictory).toBe(true);
    expect(resolution.rawState).toBeNull();
  });

  it('normalizes lowercase and padded state values', () => {
    expect(resolveEffectiveLoadState('  populated  ', 0).state).toBe('POPULATED');
    expect(resolveEffectiveLoadState(' empty ', 0).state).toBe('EMPTY');
    expect(resolveEffectiveLoadState(' empty ', 1).contradictory).toBe(true);
  });

  it('rejects non-finite and negative assignment counts', () => {
    expect(resolveEffectiveLoadState('EMPTY', Number.NaN).state).toBe('EMPTY');
    expect(resolveEffectiveLoadState('EMPTY', -5).state).toBe('EMPTY');
    expect(resolveEffectiveLoadState('EMPTY', Number.POSITIVE_INFINITY).state).toBe('EMPTY');
  });

  it('truncates fractional assignment counts', () => {
    const resolution = resolveEffectiveLoadState('EMPTY', 2.9);
    expect(resolution.state).toBe('POPULATED');
    expect(resolution.assignmentCount).toBe(2);
  });
});
