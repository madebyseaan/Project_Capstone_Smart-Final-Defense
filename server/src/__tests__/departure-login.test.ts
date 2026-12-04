/**
 * departure-login.test.ts — the login notice for a closed teacher account.
 * The notice is copy only; the route decides when credentials were proven.
 */

import { describe, expect, it } from "vitest";
import { departedAccountNotice } from "../lib/departureLogin";

const BASE = {
  status: "SUSPENDED",
  departureEffectiveAt: new Date("2026-12-02T00:00:00.000Z"),
  departureState: "ACTIVE",
  departureReason: "RESIGNED",
};

const NOW = new Date("2026-12-02T12:00:00.000Z");

describe("departedAccountNotice", () => {
  it("returns a resignation notice for an applied departure", () => {
    const notice = departedAccountNotice(BASE, NOW);
    expect(notice).toMatchObject({
      code: "ACCOUNT_DEPARTED",
      effectiveDate: "2026-12-02",
      reason: "RESIGNED",
    });
    expect(notice?.message).toContain("resignation effective 2 December 2026");
  });

  it("labels a non-resignation departure as departure", () => {
    const notice = departedAccountNotice({ ...BASE, departureReason: "LEFT" }, NOW);
    expect(notice?.message).toContain("departure effective 2 December 2026");
  });

  it("stays silent for a scheduled future departure", () => {
    expect(
      departedAccountNotice(
        {
          ...BASE,
          departureState: "SCHEDULED",
          departureEffectiveAt: new Date("2026-12-15T00:00:00.000Z"),
        },
        NOW,
      ),
    ).toBeNull();
  });

  it("treats a due scheduled departure as applied", () => {
    expect(departedAccountNotice({ ...BASE, departureState: "SCHEDULED" }, NOW)).not.toBeNull();
  });

  it("stays silent for an active account (rehired/reactivated)", () => {
    expect(departedAccountNotice({ ...BASE, status: "ACTIVE" }, NOW)).toBeNull();
  });

  it("stays silent without a departure date", () => {
    expect(departedAccountNotice({ ...BASE, departureEffectiveAt: null }, NOW)).toBeNull();
  });
});
