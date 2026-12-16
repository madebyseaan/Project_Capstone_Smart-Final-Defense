import { test, expect } from "@playwright/test";
import { login, collectProblems } from "./fixtures";

/**
 * FIX-07b — admin Teaching Load History page (read-only).
 *
 * Intercepts the history endpoint with a 3-row fixture: one discrepancy,
 * one removal, one consistent change. Opens the page, asserts the table and
 * discrepancy badge render, and leaves. No writes are made.
 */

const FIXTURE = {
  rows: [
    {
      id: "fixture-row-1",
      atlasChangeId: 21,
      schoolYearLabel: "2026-2027",
      subjectCode: "AP",
      subjectId: "subj-ap9",
      resolvedSubjectCode: "AP9",
      subjectName: "Araling Panlipunan 9",
      sectionExternalId: 73,
      sectionId: "sec-tulip",
      sectionName: "TULIP",
      sectionGradeLevel: "GRADE_9",
      previousFacultyId: "teacher-old",
      facultyId: "teacher-new",
      previousAtlasId: 14,
      facultyAtlasId: 39,
      previousTeacherName: "Old Teacher",
      teacherName: "New Teacher",
      reason: "MANUAL_REASSIGNMENT",
      category: "MANUAL",
      changedAt: "2026-12-11T06:36:00.000Z",
      changedBy: "atlas-admin",
      changedByName: "ATLAS Admin",
      batchKey: "batch-fixture-1",
      resolved: true,
      discrepancy: "NO_ACTIVE_CLASS",
      createdAt: "2026-12-11T06:40:00.000Z",
    },
    {
      id: "fixture-row-2",
      atlasChangeId: 22,
      schoolYearLabel: "2026-2027",
      subjectCode: "FIL",
      subjectId: "subj-fil8",
      resolvedSubjectCode: "FIL8",
      subjectName: "Filipino 8",
      sectionExternalId: 74,
      sectionId: "sec-makabansa",
      sectionName: "MAKABANSA",
      sectionGradeLevel: "GRADE_8",
      previousFacultyId: "teacher-new",
      facultyId: null,
      previousAtlasId: 39,
      facultyAtlasId: null,
      previousTeacherName: "New Teacher",
      teacherName: null,
      reason: "DEPARTURE",
      category: "TEACHER_LEAVING",
      changedAt: "2026-12-10T04:15:00.000Z",
      changedBy: "atlas-admin",
      changedByName: "ATLAS Admin",
      batchKey: "batch-fixture-2",
      resolved: true,
      discrepancy: null,
      createdAt: "2026-12-10T04:16:00.000Z",
    },
    {
      id: "fixture-row-3",
      atlasChangeId: 23,
      schoolYearLabel: "2026-2027",
      subjectCode: "SCI_BIO",
      subjectId: "subj-scibio8",
      resolvedSubjectCode: "SCI_BIO8",
      subjectName: "Science - Biology 8",
      sectionExternalId: 74,
      sectionId: "sec-makabansa",
      sectionName: "MAKABANSA",
      sectionGradeLevel: "GRADE_8",
      previousFacultyId: null,
      facultyId: "teacher-new",
      previousAtlasId: null,
      facultyAtlasId: 39,
      previousTeacherName: null,
      teacherName: "New Teacher",
      reason: "NEW_ASSIGNMENT",
      category: "MANUAL",
      changedAt: "2026-12-09T10:41:00.000Z",
      changedBy: "atlas-admin",
      changedByName: "ATLAS Admin",
      batchKey: "batch-fixture-3",
      resolved: true,
      discrepancy: null,
      createdAt: "2026-12-09T10:42:00.000Z",
    },
  ],
  total: 3,
  page: 1,
  limit: 50,
};

test("admin load history renders the read-only table with a discrepancy badge", async ({
  page,
}) => {
  const problems = collectProblems(page);

  await page.route("**/api/admin/teaching-load/history**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(FIXTURE),
    });
  });

  await login(page, "admin");
  await page.goto("/admin/load-history", { waitUntil: "domcontentloaded" });

  await expect(
    page.getByRole("heading", { name: "Teaching Load History", exact: false }),
  ).toBeVisible({ timeout: 30_000 });

  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(4);
  await expect(table.getByText("TULIP")).toBeVisible();
  await expect(table.getByText("NO_ACTIVE_CLASS")).toBeVisible();
  await expect(table.getByText("Removed").first()).toBeVisible();
  await expect(table.getByText("batch-fixture-1")).toBeVisible();

  // Read-only page: no mutation buttons.
  await expect(page.getByRole("button", { name: /assign|edit|delete|save/i })).toHaveCount(0);

  expect(problems).toEqual([]);
});
