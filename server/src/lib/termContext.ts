/**
 * termContext.ts — Read model for EnrollPro's authoritative active-term contract.
 *
 * Source of truth: `GET /api/integration/v1/active-term` (see
 * `docs/handoffs/2026-12-08/ACTIVE-TERM-INTEGRATION.md`).
 *
 * This module is READ-ONLY: it never gates writes, locks, finalization, or UI.
 * It caches the last verified context for 60 s, keyed by the EnrollPro school
 * year id, and never throws into a caller. A failed fetch degrades to the last
 * verified context for the same year (`stale: true`) or an UNKNOWN context.
 *
 * `activeTerm` is never fabricated — no T1 default.
 */

import { getIntegrationV1ActiveTerm, type TermWindow } from "./enrollproClient";
import { prisma } from "./prisma";
import { isDemoTermMode } from "./demoTermMode";
import { getActiveTermLabels } from "./schoolYearResolver";
import { logger } from "./logger";

export type TermState =
  | "ACTIVE"
  | "UPCOMING"
  | "BETWEEN_TERMS"
  | "ENDED"
  | "UNSCHEDULED"
  | "UNKNOWN";

export type ActiveTermIdentity = "T1" | "T2" | "T3" | "T4";

export type { TermWindow };

export interface TermContext {
  schoolYearId: number | null;
  schoolYearLabel: string | null;
  termFormat: "TRIMESTER" | "QUARTERS" | null;
  termState: TermState;
  activeTerm: ActiveTermIdentity | null;
  activeTermLabel: string | null;
  currentDate: string | null;
  currentDateTime: string | null;
  timeSource: "SYSTEM" | "MOCKED" | "UNKNOWN";
  upcomingTerm: TermWindow | null;
  previousTerm: TermWindow | null;
  source: "live" | "cached" | "db" | "unknown";
  stale: boolean;
  verifiedAt: string | null;
}

/** Cache lifetime for a verified context. */
export const TERM_CONTEXT_TTL_MS = 60_000;

const TERM_IDENTITIES: ReadonlySet<string> = new Set(["T1", "T2", "T3", "T4"]);

const TERM_STATES: ReadonlySet<string> = new Set([
  "ACTIVE",
  "UPCOMING",
  "BETWEEN_TERMS",
  "ENDED",
  "UNSCHEDULED",
]);

// One entry, tagged with the EnrollPro school year it belongs to. A context is
// never served for a different year id.
let cached: { context: TermContext; fetchedAt: number } | null = null;

function normalizeTermIdentity(value: unknown): ActiveTermIdentity | null {
  if (typeof value !== "string") return null;
  const identity = value.trim().toUpperCase();
  return TERM_IDENTITIES.has(identity) ? (identity as ActiveTermIdentity) : null;
}

function normalizeTermState(value: unknown): TermState {
  if (typeof value === "string" && TERM_STATES.has(value)) {
    return value as TermState;
  }
  return "UNKNOWN";
}

function unknownContext(): TermContext {
  return {
    schoolYearId: null,
    schoolYearLabel: null,
    termFormat: null,
    termState: "UNKNOWN",
    activeTerm: null,
    activeTermLabel: null,
    currentDate: null,
    currentDateTime: null,
    timeSource: "UNKNOWN",
    upcomingTerm: null,
    previousTerm: null,
    source: "unknown",
    stale: false,
    verifiedAt: null,
  };
}

/**
 * DEMO-only: SMART owns the term schedule; no EnrollPro call.
 * Built from `SystemSettings.currentTerm`, never fabricated.
 */
async function buildDemoContext(): Promise<TermContext> {
  const settings = await prisma.systemSettings.findUnique({
    where: { id: "main" },
    select: { currentTerm: true, currentSchoolYear: true },
  });

  const activeTerm = normalizeTermIdentity(settings?.currentTerm);

  let activeTermLabel: string | null = null;
  if (activeTerm && activeTerm !== "T4") {
    try {
      const labels = await getActiveTermLabels();
      activeTermLabel = labels[activeTerm];
    } catch {
      // Non-fatal: no active school year linked yet.
    }
  }

  return {
    schoolYearId: null,
    schoolYearLabel: settings?.currentSchoolYear ?? null,
    termFormat: null,
    termState: "ACTIVE",
    activeTerm,
    activeTermLabel,
    currentDate: null,
    currentDateTime: null,
    timeSource: "SYSTEM",
    upcomingTerm: null,
    previousTerm: null,
    source: "db",
    stale: false,
    verifiedAt: null,
  };
}

/**
 * Resolves the current term context.
 *
 * - Cache: one entry keyed by the EnrollPro school-year id, TTL 60 s.
 * - `force` bypasses the cache.
 * - `schoolYearId`: expected EnrollPro year id; when it does not match the
 *   cached entry the cache is bypassed immediately.
 * - On fetch failure: the last verified context for the same year is returned
 *   with `source: "cached"`, `stale: true`; otherwise UNKNOWN. Never throws.
 */
export async function getTermContext(opts?: {
  force?: boolean;
  schoolYearId?: number;
}): Promise<TermContext> {
  if (isDemoTermMode()) {
    return buildDemoContext();
  }

  const now = Date.now();
  if (!opts?.force && cached && now - cached.fetchedAt < TERM_CONTEXT_TTL_MS) {
    const yearMatches =
      opts?.schoolYearId === undefined || cached.context.schoolYearId === opts.schoolYearId;
    if (yearMatches) {
      return { ...cached.context, source: "cached" };
    }
  }

  try {
    const payload = await getIntegrationV1ActiveTerm();

    const context: TermContext = {
      schoolYearId: typeof payload?.schoolYearId === "number" ? payload.schoolYearId : null,
      schoolYearLabel:
        typeof payload?.schoolYearLabel === "string" ? payload.schoolYearLabel : null,
      termFormat:
        payload?.termFormat === "TRIMESTER" || payload?.termFormat === "QUARTERS"
          ? payload.termFormat
          : null,
      termState: normalizeTermState(payload?.termState),
      activeTerm: normalizeTermIdentity(payload?.activeTerm),
      activeTermLabel:
        typeof payload?.activeTermLabel === "string" ? payload.activeTermLabel : null,
      currentDate: typeof payload?.currentDate === "string" ? payload.currentDate : null,
      currentDateTime:
        typeof payload?.currentDateTime === "string" ? payload.currentDateTime : null,
      timeSource:
        payload?.timeSource === "SYSTEM" || payload?.timeSource === "MOCKED"
          ? payload.timeSource
          : "UNKNOWN",
      upcomingTerm: payload?.upcomingTerm ?? null,
      previousTerm: payload?.previousTerm ?? null,
      source: "live",
      stale: false,
      verifiedAt: new Date(now).toISOString(),
    };

    cached = { context, fetchedAt: now };
    return context;
  } catch (err: any) {
    logger.warn(`[TermContext] EnrollPro active-term fetch failed (non-fatal): ${err?.message ?? err}`);

    if (cached) {
      const yearMatches =
        opts?.schoolYearId === undefined || cached.context.schoolYearId === opts.schoolYearId;
      if (yearMatches) {
        return { ...cached.context, source: "cached", stale: true };
      }
    }

    return unknownContext();
  }
}

/** Drops the cached context (e.g. after a rollover or an explicit resync). */
export function clearTermContextCache(): void {
  cached = null;
}
