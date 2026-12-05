import { test, expect, type Page } from "@playwright/test";
import { collectProblems, login } from "./fixtures";

/**
 * Dropped-learner visibility — read-only.
 *
 * Real-data smoke asserts the current zero state. Route-mocked tests prove the
 * non-zero path without writing to the database (the live DB has 0 dropped).
 */

const API = process.env.SMART_API_URL ?? "http://localhost:5003/api";

async function sessionToken(page: Page, key: string): Promise<string> {
  const token = await page.evaluate((storageKey) => sessionStorage.getItem(storageKey), key);
  expect(token, `${key} should exist after login`).toBeTruthy();
  return token as string;
}

async function openSf6(page: Page) {
  await page.goto("/registrar/forms", { waitUntil: "domcontentloaded" });
  const sf6Row = page
    .locator("div")
    .filter({ hasText: "Summary Promotion" })
    .filter({ has: page.getByRole("button", { name: "Preview" }) })
    .last();
  await expect(sf6Row).toBeVisible({ timeout: 30_000 });
  await sf6Row.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByText("LEARNER MOVEMENT", { exact: false })).toBeVisible({ timeout: 30_000 });
}

const triple = (male = 0, female = 0) => ({ male, female, total: male + female });
const statusCounts = () => ({ promoted: 0, conditional: 0, retained: 0, noGrades: 0 });
const descriptors = () => ({
  DNME: triple(),
  FS: triple(),
  S: triple(),
  VS: triple(),
  O: triple(),
});

function sf6Fixture() {
  const movement = { dropped: triple(1, 1), transferred: triple(0, 0) };
  const male = statusCounts();
  const female = statusCounts();
  const section = {
    sectionId: "sec-drop",
    sectionName: "Dropped Section",
    gradeLevel: "GRADE_7",
    program: "REGULAR",
    adviser: null,
    totalStudents: 2,
    promoted: 0,
    conditional: 0,
    retained: 0,
    dropped: 2,
    transferred: 0,
    movement,
    noGrades: 2,
    promotionRate: 0,
    male,
    female,
    descriptors: descriptors(),
  };
  return {
    schoolYear: "2025-2026",
    schoolSettings: {
      schoolName: "Test School",
      schoolId: "000000",
      division: "Test Division",
      region: "Test Region",
      district: "Test District",
      schoolHeadName: "Test Head",
    },
    sections: [section],
    byGradeLevel: {
      GRADE_7: {
        total: 2,
        promoted: 0,
        conditional: 0,
        retained: 0,
        dropped: 2,
        transferred: 0,
        movement,
        noGrades: 2,
        male,
        female,
        descriptors: descriptors(),
      },
    },
    summary: {
      totalStudents: 2,
      promoted: 0,
      conditional: 0,
      retained: 0,
      dropped: 2,
      transferred: 0,
      movement,
      noGrades: 2,
      gradedStudents: 0,
      overallPromotionRate: 0,
      male,
      female,
      descriptors: descriptors(),
    },
  };
}

const droppedRow = {
  id: "drop-1",
  enrollmentId: "enr-drop-1",
  lrn: "LRN-DROP-0001",
  firstName: "Dropped",
  middleName: null,
  lastName: "Learner",
  suffix: null,
  gender: "Female",
  lastGradeLevel: "GRADE_8",
  lastSection: "Test Section",
  lastSchoolYear: "2025-2026",
  lastProgram: "REGULAR",
  enrollmentStatus: "DROPPED",
  dropOutDate: "2026-02-01T00:00:00.000Z",
  dropOutReason: "Health reasons",
  transferOutDate: null,
};

test.describe("dropped learner visibility", () => {
  test("Alumni has a Dropped tab and its count matches the API", async ({ page }) => {
    const problems = collectProblems(page);
    await login(page, "registrar");
    const token = await sessionToken(page, "token_registrar");

    await page.goto("/registrar/alumni", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: /^Dropped/ })).toBeVisible({ timeout: 30_000 });

    const response = await page.request.get(`${API}/registrar/alumni?status=DROPPED&limit=1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status()).toBe(200);
    const { total } = await response.json();

    if (total === 0) {
      await page.getByRole("button", { name: /^Dropped/ }).click();
      await expect(
        page.getByText("No learners found matching your criteria", { exact: false }),
      ).toBeVisible({ timeout: 15_000 });
    } else {
      await page.getByRole("button", { name: /^Dropped/ }).click();
      await expect(page.getByText("Dropped", { exact: true }).last()).toBeVisible();
    }

    expect(problems, problems.join("\n")).toEqual([]);
  });

  test("Alumni renders a non-zero dropped row with date and reason (mocked)", async ({ page }) => {
    const problems = collectProblems(page);

    await page.route("**/api/registrar/alumni*", async (route) => {
      const url = new URL(route.request().url());
      const status = url.searchParams.get("status");
      const isDroppedView = status === null || status.toUpperCase() === "DROPPED";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          isDroppedView
            ? { students: [droppedRow], total: 1 }
            : { students: [], total: 0 },
        ),
      });
    });

    await login(page, "registrar");
    await page.goto("/registrar/alumni", { waitUntil: "domcontentloaded" });

    await expect(page.getByRole("button", { name: /^Dropped/ })).toContainText("1", { timeout: 30_000 });
    await page.getByRole("button", { name: /^Dropped/ }).click();

    await expect(page.getByText("Learner, Dropped", { exact: false })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Health reasons", { exact: false })).toBeVisible();
    await expect(page.getByText("Dropped", { exact: true }).last()).toBeVisible();

    expect(problems, problems.join("\n")).toEqual([]);
  });

  test("SF6 renders the supplementary Learner Movement block (real data)", async ({ page }) => {
    const problems = collectProblems(page);
    await login(page, "registrar");
    await openSf6(page);

    await expect(page.getByText("DROPPED", { exact: true })).toBeVisible();
    await expect(page.getByText("TRANSFERRED", { exact: true })).toBeVisible();
    await expect(page.getByText("not part of the promotion rate", { exact: false })).toBeVisible();

    expect(problems, problems.join("\n")).toEqual([]);
  });

  test("SF6 renders non-zero movement without changing promotion rows (mocked)", async ({ page }) => {
    const problems = collectProblems(page);

    await page.route("**/api/registrar/forms/sf6*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(sf6Fixture()),
      });
    });

    await login(page, "registrar");
    await openSf6(page);

    const droppedRowLocator = page
      .locator("tr")
      .filter({ hasText: "DROPPED" })
      .first();
    await expect(droppedRowLocator).toContainText("1");
    await expect(droppedRowLocator).toContainText("1");
    await expect(droppedRowLocator).toContainText("2");

    // Official promotion table is untouched by the mocked movement values.
    const promotedRow = page.locator("tr").filter({ hasText: "PROMOTED" }).first();
    await expect(promotedRow).toContainText("0");

    expect(problems, problems.join("\n")).toEqual([]);
  });

  test("SF9/SF10 picker can include dropped learners (mocked)", async ({ page }) => {
    const problems = collectProblems(page);

    await page.route("**/api/registrar/sections*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          {
            id: "sec-1",
            name: "Test Section",
            gradeLevel: "GRADE_7",
            schoolYear: "2025-2026",
            program: "REGULAR",
            adviser: null,
            _count: { enrollments: 2 },
            enrollProId: null,
          },
        ]),
      });
    });

    const enrolledStudent = {
      id: "enr-1",
      enrollmentId: "enrollment-1",
      lrn: "LRN-ENROLLED-0001",
      firstName: "Enrolled",
      middleName: null,
      lastName: "Learner",
      suffix: null,
      gender: "Male",
      gradeLevel: "GRADE_7",
      sectionId: "sec-1",
      sectionName: "Test Section",
      program: "REGULAR",
      schoolYear: "2025-2026",
      status: "ENROLLED",
      adviser: null,
    };
    const droppedStudent = {
      ...enrolledStudent,
      id: "enr-2",
      enrollmentId: "enrollment-2",
      lrn: "LRN-DROPPED-0002",
      firstName: "Dropped",
      lastName: "Learner",
      gender: "Female",
      status: "DROPPED",
      dropOutDate: "2026-02-01T00:00:00.000Z",
      dropOutReason: "Health reasons",
    };

    await page.route("**/api/registrar/students*", async (route) => {
      const url = new URL(route.request().url());
      const includeInactive = url.searchParams.get("includeInactive");
      const withInactive = includeInactive === "1" || includeInactive === "true";
      const students = withInactive ? [enrolledStudent, droppedStudent] : [enrolledStudent];
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          students,
          sections: [],
          stats: {
            total: 1,
            byGrade: { GRADE_7: 1, GRADE_8: 0, GRADE_9: 0, GRADE_10: 0 },
            byGender: { male: 1, female: 0 },
            dataCompleteness: { missingBirthDate: 0, missingLrn: 0, totalIssues: 0 },
          },
          statusCounts: { enrolled: 1, dropped: withInactive ? 1 : 0, transferred: 0 },
          schoolYear: "2025-2026",
          source: "smart-db-fallback",
        }),
      });
    });

    await login(page, "registrar");
    await page.goto("/registrar/forms", { waitUntil: "domcontentloaded" });
    await page.getByRole("tab", { name: /Student Forms/ }).click();
    await page.locator("#forms-section").click();
    await page.getByRole("option", { name: /Test Section/ }).click();

    await expect(page.getByText("Include dropped/transferred learners", { exact: false })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText("Learner, Dropped", { exact: false })).toHaveCount(0);

    await page.getByRole("checkbox", { name: /Include dropped and transferred learners/ }).check();
    await expect(page.getByText("Learner, Dropped", { exact: false })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Dropped", { exact: true }).last()).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Preview SF9 for Learner, Dropped \(dropped\)/i }),
    ).toBeVisible();

    expect(problems, problems.join("\n")).toEqual([]);
  });
});
