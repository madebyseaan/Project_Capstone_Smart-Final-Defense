/**
 * atlasYearAlignment.ts
 *
 * One-shot reconciliation of ATLAS's resolved active school year against
 * EnrollPro's active year.
 *
 * ATLAS mirrors EnrollPro's numeric school-year id. A mismatch means one side
 * has not finished a rollover, and applying a teaching load then would file it
 * under the wrong label. The ATLAS active-year resolution is cached for five
 * minutes, so a value resolved just before a rollover can outlive it.
 *
 * Policy:
 *  - If the years already match, do nothing.
 *  - On a mismatch, drop the cached resolution and perform exactly one live
 *    lookup.
 *  - If the live lookup matches, continue with it.
 *  - Otherwise fail closed. Invalidate again so the next sync cycle cannot
 *    reuse a known-mismatched value for the rest of the cache TTL.
 *
 * The pure `alignAtlasYear` function is dependency-injected so the retry policy
 * can be unit-tested without Prisma, HTTP, or environment side effects.
 */

export interface AtlasYearRef {
  id: number;
  source: string;
}

export interface AtlasYearAlignmentDeps {
  /** One cache-bypassing lookup of ATLAS's live active year. */
  resolveFresh: () => Promise<AtlasYearRef | null>;
  /** Drop the cached active-year resolution. */
  invalidate: () => void;
}

export type AtlasYearAlignmentResult =
  | { aligned: true; year: AtlasYearRef; refreshed: boolean }
  | { aligned: false; year: AtlasYearRef | null; refreshed: boolean };

export async function alignAtlasYear(
  current: AtlasYearRef,
  enrollProYearId: number,
  deps: AtlasYearAlignmentDeps,
): Promise<AtlasYearAlignmentResult> {
  if (current.id === enrollProYearId) {
    return { aligned: true, year: current, refreshed: false };
  }

  deps.invalidate();

  let fresh: AtlasYearRef | null = null;
  try {
    fresh = await deps.resolveFresh();
  } catch {
    fresh = null;
  }

  if (fresh?.id === enrollProYearId) {
    return { aligned: true, year: fresh, refreshed: true };
  }

  // Do not pin a known mismatch for the next cycle.
  deps.invalidate();
  return { aligned: false, year: fresh, refreshed: true };
}

/**
 * Runtime-context-backed wrapper. The dynamic import keeps the pure helper free
 * of HTTP/environment side effects when it is imported by unit tests.
 */
export async function alignAtlasYearWithRuntime(
  current: AtlasYearRef,
  enrollProYearId: number,
): Promise<AtlasYearAlignmentResult> {
  const {
    ATLAS_REQUEST_TIMEOUT_MS,
    getAtlasRuntimeContext,
    invalidateAtlasSchoolYearCache,
  } = await import('./sync/httpClient');

  return alignAtlasYear(current, enrollProYearId, {
    resolveFresh: async () => {
      const ctx = await getAtlasRuntimeContext({
        retries: 0,
        timeoutMs: ATLAS_REQUEST_TIMEOUT_MS,
      });
      const id = Number(ctx?.activeSchoolYearId);
      return Number.isFinite(id) && id > 0
        ? { id, source: 'runtime-context' }
        : null;
    },
    invalidate: invalidateAtlasSchoolYearCache,
  });
}
