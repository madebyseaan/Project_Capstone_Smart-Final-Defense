/**
 * enrollpro-lifecycle-status.test.ts — Status extraction across EnrollPro feeds.
 *
 * Locks the field-name drift that hid transferred-out learners:
 *  - learners feed puts the application status on `status`;
 *  - SMART students feed puts it on `enrollmentStatus`, and `eosyStatus` is
 *    null for mid-year transfers;
 *  - an empty `eosyStatus` string must not mask `enrollmentStatus`.
 */
import { describe, expect, it } from "vitest";
import {
  classifyEpRow,
  classifyEpStatus,
  isEpTerminalStatus,
  readEpLifecycleStatus,
} from "../lib/enrollproLifecycleStatus";

describe("readEpLifecycleStatus", () => {
  it("reads the learners-feed status", () => {
    expect(readEpLifecycleStatus({ status: "TRANSFERRED_OUT" })).toBe("TRANSFERRED_OUT");
  });

  it("falls back to enrollmentStatus when eosyStatus is null (mid-year transfer)", () => {
    expect(
      readEpLifecycleStatus({ enrollmentStatus: "TRANSFERRED_OUT", eosyStatus: null }),
    ).toBe("TRANSFERRED_OUT");
  });

  it("does not let an empty eosyStatus mask enrollmentStatus", () => {
    expect(
      readEpLifecycleStatus({ enrollmentStatus: "DROPPED", eosyStatus: "" }),
    ).toBe("DROPPED");
  });

  it("reads nested enrollment/learner statuses", () => {
    expect(readEpLifecycleStatus({ enrollment: { status: "DROPPED" } })).toBe("DROPPED");
    expect(readEpLifecycleStatus({ learner: { status: "TRANSFERRED_OUT" } })).toBe("TRANSFERRED_OUT");
  });

  it("prefers a terminal learnerStatus over an ARCHIVED application status", () => {
    const row = { status: "ARCHIVED", learner: { learnerStatus: "TRANSFERRED_OUT" } };
    expect(readEpLifecycleStatus(row)).toBe("TRANSFERRED_OUT");
    expect(classifyEpRow(row)).toBe("TRANSFERRED");
  });

  it("prefers a terminal eosyStatus over a non-terminal application status", () => {
    expect(
      readEpLifecycleStatus({ status: "OFFICIALLY_ENROLLED", eosyStatus: "TRANSFERRED_OUT" }),
    ).toBe("TRANSFERRED_OUT");
  });

  it("never lets a stale learnerStatus override an active application status", () => {
    expect(classifyEpRow({ status: "OFFICIALLY_ENROLLED", learnerStatus: "TRANSFERRED_OUT" })).toBe(
      "ENROLLED",
    );
  });

  it("treats an explicit lifecycle date as terminal when no status string is readable", () => {
    expect(classifyEpRow({ transferOutDate: "2026-03-01T00:00:00.000Z" })).toBe("TRANSFERRED");
    expect(classifyEpRow({ dropOutDate: "2026-03-01T00:00:00.000Z" })).toBe("DROPPED");
  });
});

describe("lifecycle authority", () => {
  it("reports ENROLLED when an active status carries a stale learnerStatus", () => {
    const row = { status: "OFFICIALLY_ENROLLED", learnerStatus: "TRANSFERRED_OUT" };
    expect(readEpLifecycleStatus(row)).toBe("OFFICIALLY_ENROLLED");
    expect(classifyEpRow(row)).toBe("ENROLLED");
  });

  it("falls back to learnerStatus when the application status is ARCHIVED", () => {
    const row = { status: "ARCHIVED", learnerStatus: "TRANSFERRED_OUT" };
    expect(readEpLifecycleStatus(row)).toBe("TRANSFERRED_OUT");
    expect(classifyEpRow(row)).toBe("TRANSFERRED");
  });

  it("keeps TRANSFERRING_OUT classified as TRANSFERRED", () => {
    expect(classifyEpRow({ status: "TRANSFERRING_OUT" })).toBe("TRANSFERRED");
    expect(readEpLifecycleStatus({ status: "TRANSFERRING_OUT" })).toBe("TRANSFERRING_OUT");
  });

  it("reads a terminal eosyStatus on an ARCHIVED row", () => {
    const row = { status: "ARCHIVED", eosyStatus: "TRANSFERRED_OUT" };
    expect(readEpLifecycleStatus(row)).toBe("TRANSFERRED_OUT");
    expect(classifyEpRow(row)).toBe("TRANSFERRED");
  });
});

describe("classifyEpRow", () => {
  it("classifies a transferred-out SMART feed row with no eosyStatus", () => {
    expect(classifyEpRow({ enrollmentStatus: "TRANSFERRED_OUT", eosyStatus: null })).toBe("TRANSFERRED");
  });

  it("keeps transferred-in learners enrolled", () => {
    expect(classifyEpRow({ status: "TRANSFERRED_IN" })).toBe("ENROLLED");
  });

  it("classifies EOSY and application variants", () => {
    expect(classifyEpStatus("TRANSFERRED_OUT_TO_ALS")).toBe("TRANSFERRED");
    expect(classifyEpStatus("DROPPED_OUT")).toBe("DROPPED");
    expect(classifyEpStatus("OFFICIALLY_ENROLLED")).toBe("ENROLLED");
    expect(classifyEpStatus("SECTIONED")).toBe("ENROLLED");
    expect(classifyEpStatus("COMPLETED")).toBe("GRADUATED");
    expect(classifyEpStatus("")).toBeNull();
  });

  it("marks only terminal statuses as terminal", () => {
    expect(isEpTerminalStatus("TRANSFERRED")).toBe(true);
    expect(isEpTerminalStatus("DROPPED")).toBe(true);
    expect(isEpTerminalStatus("GRADUATED")).toBe(true);
    expect(isEpTerminalStatus("ENROLLED")).toBe(false);
    expect(isEpTerminalStatus(null)).toBe(false);
  });
});
