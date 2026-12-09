/**
 * effectiveLoadState.ts — normalize ATLAS effective teaching-load state.
 *
 * ATLAS's `source.state` is maintained independently of the `assignments[]`
 * array it is published with. When the two disagree (state=EMPTY while
 * assignments are present), taking the flag literally makes consumers treat a
 * fully populated school year as empty — SMART then skips mapping the load and
 * eventually mass-archives every current-year ClassAssignment.
 *
 * The assignment list is the actual published ownership data, so a
 * contradictory payload is normalized to POPULATED and reported as
 * `contradictory` so callers can log/audit the contract violation without
 * acting on it destructively.
 *
 * A genuine empty payload (EMPTY + no assignments) stays EMPTY.
 */

export type NormalizedEffectiveLoadState = 'EMPTY' | 'POPULATED';

export interface EffectiveLoadStateResolution {
  /** State consumers must act on (never contradicts the assignment list). */
  state: NormalizedEffectiveLoadState;
  /** ATLAS reported EMPTY but published assignments — contract violation. */
  contradictory: boolean;
  /** Raw state exactly as reported by ATLAS (normalized to uppercase). */
  rawState: string | null;
  /** Assignment count the resolution was computed from. */
  assignmentCount: number;
}

export function resolveEffectiveLoadState(
  rawState: string | null | undefined,
  assignmentCount: number | null | undefined,
): EffectiveLoadStateResolution {
  const normalizedRaw = String(rawState ?? '').trim().toUpperCase();
  const count =
    typeof assignmentCount === 'number' && Number.isFinite(assignmentCount) && assignmentCount > 0
      ? Math.trunc(assignmentCount)
      : 0;

  if (normalizedRaw === 'POPULATED') {
    return { state: 'POPULATED', contradictory: false, rawState: normalizedRaw, assignmentCount: count };
  }

  if (count > 0) {
    return { state: 'POPULATED', contradictory: true, rawState: normalizedRaw || null, assignmentCount: count };
  }

  return { state: 'EMPTY', contradictory: false, rawState: normalizedRaw || null, assignmentCount: count };
}
