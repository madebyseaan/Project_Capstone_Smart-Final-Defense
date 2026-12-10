import { test, expect } from "@playwright/test";
import { collectProblems, login } from "./fixtures";

/**
 * FIX-05a — Record exit (registrar), read-only.
 *
 * The learner list and the documents index are mocked so the spec is
 * deterministic; the PUT is intercepted and asserted (never written). The
 * dialog, the request body, the toast and the drawer refresh are the contract.
 */

const YEAR = "2025-2026";

const learner = {
  id: "stu-e2e-exit",
  enrollmentId: "enr-e2e-exit",
  lrn: "136000000001",
  firstName: "Maria",
  middleName: "Santos",
  lastName: "Dela Cruz",
  suffix: null,
  gender: "FEMALE",
  birthDate: "2012-06-01T00:00:00.000Z",
  address: "1 Test Street",
  guardianName: "Ana Dela Cruz",
  guardianContact: "09170000000",
  gradeLevel: "GRADE_7",
  sectionId: "sec-e2e-1",
  sectionName: "Sampaguita",
  program: "REGULAR",
  schoolYear: YEAR,
  status: "ENROLLED",
  dropOutDate: null,
  dropOutReason: null,
  exitReason: null,
  exitEffectiveDate: null,
  transferOutDate: null,
  transferInDate: null,
  adviser: null,
};

const studentsPayload = {
  students: [learner],
  sections: [],
  stats: {
    total: 1,
    byGrade: { GRADE_7: 1, GRADE_8: 0, GRADE_9: 0, GRADE_10: 0 },
    byGender: { male: 0, female: 1 },
    dataCompleteness: { missingBirthDate: 0, missingLrn: 0, totalIssues: 0 },
  },
  statusCounts: { enrolled: 1, dropped: 0, transferred: 0 },
  schoolYear: YEAR,
  source: "smart-db-fallback",
};

const indexEntry = {
  sf10: false,
  reportCardYears: [] as string[],
  priorRecords: 0,
  remedial: false,
  attendance: false,
};

test.describe("registrar — record exit", () => {
  test("records a DECEASED exit through the drawer dialog (intercepted, no write)", async ({ page }) => {
    const problems = collectProblems(page);

    await login(page, "registrar");

    await page.route("**/api/registrar/students**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/documents-index")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ index: { [learner.id]: indexEntry } }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(studentsPayload),
      });
    });

    let putBody: Record<string, unknown> | null = null;
    await page.route("**/api/registrar/enrollment/*/status", async (route) => {
      if (route.request().method() !== "PUT") {
        await route.continue();
        return;
      }
      putBody = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          enrollment: {
            id: learner.enrollmentId,
            status: "DROPPED",
            exitReason: "DECEASED",
            exitEffectiveDate: "2026-11-20T00:00:00.000Z",
            dropOutDate: "2026-11-20T00:00:00.000Z",
          },
        }),
      });
    });

    await page.goto("/registrar/students", { waitUntil: "domcontentloaded" });

    const openDocs = page
      .locator('button[aria-label="Open all documents for Dela Cruz, Maria"]:visible')
      .first();
    await expect(openDocs).toBeVisible({ timeout: 30_000 });
    await openDocs.click();

    // Overview tab of the records drawer.
    await expect(page.getByRole("heading", { name: /Records — Dela Cruz/ })).toBeVisible({ timeout: 15_000 });

    const recordExitTrigger = page.getByRole("button", { name: "Record exit" }).first();
    await expect(recordExitTrigger).toBeVisible();
    await recordExitTrigger.click();

    const dialog = page
      .getByRole("dialog")
      .filter({ has: page.getByLabel("Effective date") });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Deceased", { exact: true })).toBeVisible();

    await dialog.getByLabel("Effective date").fill("2026-11-20");
    await dialog.getByRole("button", { name: "Record exit" }).click();

    await expect(page.getByText("Exit recorded", { exact: true })).toBeVisible({ timeout: 15_000 });

    expect(putBody).toEqual({
      status: "DROPPED",
      exitReason: "DECEASED",
      exitEffectiveDate: "2026-11-20",
    });

    // The drawer refreshes in place: exit rows + DROPPED badge.
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Exit reason", { exact: true })).toBeVisible();
    await expect(page.getByText("Exit date", { exact: true })).toBeVisible();
    await expect(page.getByText("Deceased", { exact: true })).toBeVisible();

    expect(problems, problems.join("\n")).toEqual([]);
  });
});
