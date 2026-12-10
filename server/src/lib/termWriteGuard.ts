/**
 * termWriteGuard.ts — Fail-closed gate for term-scoped writes (FIX-03b).
 *
 * Authority: `getTermContext()` (EnrollPro's active-term contract). This module
 * never writes. It denies a write when the term cannot be verified, the format
 * is unsupported, no term is active, the requested term is in the future, or
 * the context belongs to a different school year than SMART's active year.
 *
 * Past terms stay allowed here; the existing per-route past-term comparison and
 * approved `GradeEditRequest` bypass remain untouched downstream.
 */

import type { Response } from "express";
import { getTermContext, type TermContext, type TermState, type TermWindow } from "./termContext";
import { getActiveSchoolYearLabel } from "./schoolYearResolver";

export type TermDenialReason =
  | "NO_ACTIVE_TERM"
  | "FUTURE_TERM"
  | "UNVERIFIED"
  | "YEAR_MISMATCH"
  | "UNSUPPORTED_FORMAT";

export interface TermDenial {
  code: "TERM_NOT_ACTIVE" | "TERM_NOT_STARTED";
  message: string;
  termState: TermState;
  activeTerm: string | null;
  upcomingTerm: TermWindow | null;
  reason: TermDenialReason;
}

/** SMART only grades T1..T3 (Prisma `Term` enum). */
const TERM_ORDER: Record<string, number> = { T1: 1, T2: 2, T3: 3 };

function buildDenial(
  ctx: TermContext,
  code: TermDenial["code"],
  reason: TermDenialReason,
  message: string,
): TermDenial {
  return {
    code,
    message,
    termState: ctx.termState,
    activeTerm: ctx.activeTerm,
    upcomingTerm: ctx.upcomingTerm,
    reason,
  };
}

function upcomingStartMessage(ctx: TermContext, prefix: string): string {
  if (ctx.upcomingTerm) {
    return `${prefix} ${ctx.upcomingTerm.displayLabel} starts ${ctx.upcomingTerm.startDate}.`;
  }
  return prefix;
}

/** Unverified context (stale / UNKNOWN / UNSCHEDULED) or unsupported format. */
function checkVerifiedAndFormat(ctx: TermContext): TermDenial | null {
  if (ctx.stale || ctx.termState === "UNKNOWN" || ctx.termState === "UNSCHEDULED") {
    return buildDenial(
      ctx,
      "TERM_NOT_ACTIVE",
      "UNVERIFIED",
      "The term schedule cannot be verified right now. Term-scoped writes are locked.",
    );
  }

  // DEMO-only contexts (`source: "db"`) are SMART-owned and always 3-term;
  // they legitimately have no EnrollPro termFormat.
  if (ctx.termFormat !== "TRIMESTER" && ctx.source !== "db") {
    return buildDenial(
      ctx,
      "TERM_NOT_ACTIVE",
      "UNSUPPORTED_FORMAT",
      "This school year uses a term format SMART does not support for grading yet.",
    );
  }

  return null;
}

/** EnrollPro's year must be SMART's active year; a mismatch fails closed. */
async function checkSchoolYear(ctx: TermContext): Promise<TermDenial | null> {
  let activeYearLabel: string | null = null;
  try {
    activeYearLabel = await getActiveSchoolYearLabel();
  } catch {
    activeYearLabel = null;
  }

  if (!ctx.schoolYearLabel || !activeYearLabel || ctx.schoolYearLabel !== activeYearLabel) {
    return buildDenial(
      ctx,
      "TERM_NOT_ACTIVE",
      "YEAR_MISMATCH",
      "The active school year changed. Reload before writing.",
    );
  }

  return null;
}

/**
 * Gates grade/AIMS/ECR writes. Returns `null` when the write is allowed.
 * `term` is the requested SMART term (T1..T3); omit for term-agnostic writes
 * that still require an active term.
 */
export async function assertTermWriteAction(term?: string | null): Promise<TermDenial | null> {
  const ctx = await getTermContext();

  const unverified = checkVerifiedAndFormat(ctx);
  if (unverified) return unverified;

  switch (ctx.termState) {
    case "UPCOMING":
      return buildDenial(
        ctx,
        "TERM_NOT_ACTIVE",
        "NO_ACTIVE_TERM",
        upcomingStartMessage(ctx, "Term not yet active."),
      );
    case "BETWEEN_TERMS":
      return buildDenial(
        ctx,
        "TERM_NOT_ACTIVE",
        "NO_ACTIVE_TERM",
        upcomingStartMessage(ctx, "No term is active."),
      );
    case "ENDED":
      return buildDenial(
        ctx,
        "TERM_NOT_ACTIVE",
        "NO_ACTIVE_TERM",
        "The school year has ended. Term-scoped writes are locked.",
      );
    case "ACTIVE":
      break;
    default:
      return buildDenial(
        ctx,
        "TERM_NOT_ACTIVE",
        "UNVERIFIED",
        "The term schedule cannot be verified right now. Term-scoped writes are locked.",
      );
  }

  const yearDenial = await checkSchoolYear(ctx);
  if (yearDenial) return yearDenial;

  if (!ctx.activeTerm) {
    return buildDenial(ctx, "TERM_NOT_ACTIVE", "NO_ACTIVE_TERM", "No active term.");
  }

  const requestedOrder = term ? TERM_ORDER[term] : undefined;
  const activeOrder = TERM_ORDER[ctx.activeTerm];
  if (requestedOrder !== undefined && activeOrder !== undefined && requestedOrder > activeOrder) {
    return buildDenial(
      ctx,
      "TERM_NOT_ACTIVE",
      "FUTURE_TERM",
      `${term} has not started. The active term is ${ctx.activeTerm}.`,
    );
  }

  return null;
}

/**
 * Gates term finalization / unfinalization: a term may only be finalized once
 * it has started. `ENDED` allows any T1..T3; `BETWEEN_TERMS` allows up to the
 * previous term; `UPCOMING` allows none.
 */
export async function assertTermStarted(term: string): Promise<TermDenial | null> {
  const ctx = await getTermContext();

  const unverified = checkVerifiedAndFormat(ctx);
  if (unverified) return unverified;

  const yearDenial = await checkSchoolYear(ctx);
  if (yearDenial) return yearDenial;

  const requestedOrder = TERM_ORDER[term];
  const notStarted = (message: string, reason: TermDenialReason = "FUTURE_TERM") =>
    buildDenial(ctx, "TERM_NOT_STARTED", reason, message);

  if (requestedOrder === undefined) {
    return notStarted(`Unknown term ${term}.`);
  }

  switch (ctx.termState) {
    case "UPCOMING":
      return notStarted(
        upcomingStartMessage(ctx, "Term not yet active."),
        "NO_ACTIVE_TERM",
      );
    case "BETWEEN_TERMS": {
      const previousOrder = ctx.previousTerm ? TERM_ORDER[ctx.previousTerm.identity] : undefined;
      if (previousOrder !== undefined && requestedOrder <= previousOrder) return null;
      return notStarted(`${term} has not started yet.`);
    }
    case "ENDED":
      // Every configured term has started by the time the year ends.
      return null;
    case "ACTIVE": {
      const activeOrder = TERM_ORDER[ctx.activeTerm ?? ""];
      if (activeOrder !== undefined && requestedOrder <= activeOrder) return null;
      return notStarted(`${term} has not started. The active term is ${ctx.activeTerm}.`);
    }
    default:
      return notStarted(
        "The term schedule cannot be verified right now. Term-scoped writes are locked.",
        "UNVERIFIED",
      );
  }
}

/**
 * Gates attendance writes by date. Dates at or after the upcoming term's start
 * are denied; past dates stay writable. Once the year has ended, dates after
 * the final term's end date are denied, and a missing final term date fails
 * closed as UNVERIFIED. When no term is active and no upcoming term is known,
 * future dates are denied.
 */
export async function assertAttendanceDateWritable(date: Date): Promise<TermDenial | null> {
  const ctx = await getTermContext();

  const unverified = checkVerifiedAndFormat(ctx);
  if (unverified) return unverified;

  const yearDenial = await checkSchoolYear(ctx);
  if (yearDenial) return yearDenial;

  const dateLabel = date.toISOString().slice(0, 10);

  if (ctx.upcomingTerm && dateLabel >= ctx.upcomingTerm.startDate) {
    return buildDenial(
      ctx,
      "TERM_NOT_ACTIVE",
      "FUTURE_TERM",
      `${ctx.upcomingTerm.displayLabel} has not started. Attendance for ${dateLabel} is locked until ${ctx.upcomingTerm.startDate}.`,
    );
  }

  if (ctx.termState === "ENDED") {
    const lastEnd = ctx.previousTerm?.endDate ?? null;
    if (!lastEnd) {
      return buildDenial(
        ctx,
        "TERM_NOT_ACTIVE",
        "UNVERIFIED",
        "The term schedule cannot be verified right now. Attendance dates are locked.",
      );
    }
    if (dateLabel > lastEnd) {
      return buildDenial(
        ctx,
        "TERM_NOT_ACTIVE",
        "FUTURE_TERM",
        `The school year ended on ${lastEnd}. Attendance for ${dateLabel} is locked.`,
      );
    }
    return null;
  }

  if (!ctx.activeTerm && !ctx.upcomingTerm) {
    return buildDenial(
      ctx,
      "TERM_NOT_ACTIVE",
      "NO_ACTIVE_TERM",
      "No active term. Future attendance dates are locked.",
    );
  }

  return null;
}

/** Sends the standard 423 denial body. Never includes secrets or stacks. */
export function sendTermWriteDenial(res: Response, denial: TermDenial): void {
  res.status(423).json(denial);
}
