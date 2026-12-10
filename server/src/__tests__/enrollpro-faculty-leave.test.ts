/**
 * enrollpro-faculty-leave.test.ts — EnrollPro 2026-12-08 on-leave contract.
 *
 * The leave window is read live from the faculty feed and never persisted:
 * start (`serviceEffectiveDate`), end (`serviceUntilDate`, null = open-ended),
 * reason (`serviceRemarks`) and evidence paths (names only). ON_LEAVE is not a
 * separation and must never disable login.
 */

import { describe, it, expect } from "vitest";
import {
  applyFacultyServiceFields,
  mapFacultyToTeacher,
} from "../lib/enrollproClient";
import type {
  EnrollProTeacher,
  IntegrationV1Faculty,
} from "../lib/enrollproClient";
import {
  isPermanentSeparationStatus,
  shouldReactivateRehire,
} from "../lib/enrollproSync";

function faculty(overrides: Partial<IntegrationV1Faculty> = {}): IntegrationV1Faculty {
  return {
    teacherId: 451,
    employeeId: "1234567",
    firstName: "MARIA",
    lastName: "SANTOS",
    fullName: "SANTOS, MARIA",
    email: "maria.santos@example.test",
    isActive: true,
    sectionCount: 2,
    isClassAdviser: false,
    advisorySectionId: null,
    advisorySectionName: null,
    advisorySectionGradeLevelId: null,
    advisorySectionGradeLevelName: null,
    schoolYearId: 8,
    schoolYearLabel: "2024-2025",
    serviceStatus: "ON_LEAVE",
    serviceStatusSource: "MANUAL",
    serviceStatusChangedAt: "2026-12-07T02:15:00.000Z",
    serviceEffectiveDate: "2026-12-07",
    serviceUntilDate: "2027-03-31",
    serviceRemarks: "Maternity leave",
    serviceEvidencePaths: ["/uploads/leave-certificate-1733529600000.pdf"],
    ...overrides,
  };
}

function teacher(overrides: Partial<EnrollProTeacher> = {}): EnrollProTeacher {
  return {
    id: 451,
    employeeId: "1234567",
    firstName: "MARIA",
    lastName: "SANTOS",
    email: "maria.santos@example.test",
    isActive: true,
    subjects: [],
    ...overrides,
  };
}

describe("EnrollPro faculty on-leave details", () => {
  it("maps the leave window, reason, evidence and changed timestamp", () => {
    const mapped = mapFacultyToTeacher(faculty());

    expect(mapped.serviceStatus).toBe("ON_LEAVE");
    expect(mapped.serviceEffectiveDate).toBe("2026-12-07");
    expect(mapped.serviceUntilDate).toBe("2027-03-31");
    expect(mapped.serviceRemarks).toBe("Maternity leave");
    expect(mapped.serviceEvidencePaths).toEqual([
      "/uploads/leave-certificate-1733529600000.pdf",
    ]);
    expect(mapped.serviceStatusChangedAt).toBe("2026-12-07T02:15:00.000Z");
  });

  it("keeps a null end date (open-ended) and null fields as null", () => {
    const mapped = mapFacultyToTeacher(
      faculty({ serviceUntilDate: null, serviceRemarks: null, serviceStatusChangedAt: null }),
    );

    expect(mapped.serviceUntilDate).toBeNull();
    expect(mapped.serviceRemarks).toBeNull();
    expect(mapped.serviceStatusChangedAt).toBeNull();
  });

  it("defaults evidence to an empty array when the feed omits it", () => {
    expect(mapFacultyToTeacher(faculty({ serviceEvidencePaths: undefined })).serviceEvidencePaths).toEqual([]);
    expect(mapFacultyToTeacher(faculty({ serviceEvidencePaths: null })).serviceEvidencePaths).toEqual([]);
  });

  it("keeps the existing remark, evidence and timestamp when the row omits them", () => {
    const existing = teacher({
      serviceStatus: "ON_LEAVE",
      serviceEffectiveDate: "2026-12-07",
      serviceUntilDate: "2027-03-31",
      serviceRemarks: "Maternity leave",
      serviceEvidencePaths: ["/uploads/existing.pdf"],
      serviceStatusChangedAt: "2026-12-07T02:15:00.000Z",
    });

    const merged = applyFacultyServiceFields(
      existing,
      faculty({
        serviceRemarks: undefined,
        serviceEvidencePaths: undefined,
        serviceStatusChangedAt: undefined,
      }),
    );

    expect(merged.serviceRemarks).toBe("Maternity leave");
    expect(merged.serviceEvidencePaths).toEqual(["/uploads/existing.pdf"]);
    expect(merged.serviceStatusChangedAt).toBe("2026-12-07T02:15:00.000Z");
    expect(merged.serviceEffectiveDate).toBe("2026-12-07");
    expect(merged.serviceUntilDate).toBe("2027-03-31");
  });

  it("replaces remark, evidence and timestamp when the row carries them", () => {
    const existing = teacher({
      serviceStatus: "ON_LEAVE",
      serviceRemarks: "Maternity leave",
      serviceEvidencePaths: ["/uploads/existing.pdf"],
      serviceStatusChangedAt: "2026-12-07T02:15:00.000Z",
    });

    const merged = applyFacultyServiceFields(
      existing,
      faculty({
        serviceRemarks: "Extended maternity leave",
        serviceEvidencePaths: ["/uploads/updated.pdf", "/uploads/second.pdf"],
        serviceStatusChangedAt: "2026-12-09T08:00:00.000Z",
      }),
    );

    expect(merged.serviceRemarks).toBe("Extended maternity leave");
    expect(merged.serviceEvidencePaths).toEqual([
      "/uploads/updated.pdf",
      "/uploads/second.pdf",
    ]);
    expect(merged.serviceStatusChangedAt).toBe("2026-12-09T08:00:00.000Z");
  });

  it("defaults evidence to [] when neither row nor existing row has any", () => {
    const merged = applyFacultyServiceFields(
      teacher({ serviceEvidencePaths: null }),
      faculty({ serviceEvidencePaths: undefined }),
    );

    expect(merged.serviceEvidencePaths).toEqual([]);
  });

  it("does not record a departure or disable login for ON_LEAVE", () => {
    expect(isPermanentSeparationStatus("ON_LEAVE")).toBe(false);
    expect(shouldReactivateRehire({ serviceStatus: "ON_LEAVE" })).toBe(true);

    const merged = applyFacultyServiceFields(
      teacher({ isActive: false }),
      faculty({ serviceStatus: "ON_LEAVE", isActive: true }),
    );
    expect(merged.isActive).toBe(true);
  });
});
