/**
 * departureLogin.ts — login copy for an account closed by a teacher departure.
 *
 * This module only formats the notice. The caller must have already proven the
 * password before showing it; an employee ID alone is never enough (that would
 * turn login into an account-status oracle).
 */
import { shouldApplyDeparture } from "./atlasDepartures";

export interface DepartureLoginUser {
  status: string;
  departureEffectiveAt: Date | null;
  departureState: string | null;
  departureReason: string | null;
}

export interface DepartureLoginNotice {
  code: "ACCOUNT_DEPARTED";
  message: string;
  effectiveDate: string;
  reason: string;
}

const DATE_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

function reasonWord(reason: string | null): string {
  return String(reason ?? "").trim().toUpperCase() === "RESIGNED" ? "resignation" : "departure";
}

/**
 * Returns the closed-account notice only when the departure is actually in
 * effect. A SCHEDULED future departure stays silent so the teacher can still
 * sign in until the effective date.
 */
export function departedAccountNotice(
  user: DepartureLoginUser,
  now: Date = new Date(),
): DepartureLoginNotice | null {
  if (user.status === "ACTIVE" || !user.departureEffectiveAt) return null;

  const applied =
    user.departureState === "ACTIVE" ||
    shouldApplyDeparture(undefined, user.departureEffectiveAt, now);
  if (!applied) return null;

  const reason = String(user.departureReason ?? "OTHER").trim().toUpperCase() || "OTHER";
  return {
    code: "ACCOUNT_DEPARTED",
    reason,
    effectiveDate: user.departureEffectiveAt.toISOString().slice(0, 10),
    message:
      `This account was closed due to ${reasonWord(user.departureReason)} effective ` +
      `${DATE_FORMAT.format(user.departureEffectiveAt)}. ` +
      "If you believe this is an error, contact the school administrator.",
  };
}
