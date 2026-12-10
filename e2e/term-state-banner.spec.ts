import { test, expect, type Page } from "@playwright/test";
import { collectProblems, login } from "./fixtures";

/**
 * Read-only: the dashboard payload is intercepted and overridden with a term
 * state. No writes, no database mutation, no new API request.
 */

const UPCOMING_TERM = {
  identity: "T1",
  displayLabel: "TERM 1",
  order: 1,
  startDate: "2026-06-03",
  endDate: "2026-09-06",
};

async function stubDashboard(page: Page, overrides: Record<string, unknown>): Promise<void> {
  await page.route("**/api/grades/dashboard", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({ response, json: { ...json, ...overrides } });
  });
}

test.describe("term state banner", () => {
  test("UPCOMING shows the lock banner with the upcoming start date", async ({ page }) => {
    const problems = collectProblems(page);
    await login(page, "teacher");
    await stubDashboard(page, { termState: "UPCOMING", upcomingTerm: UPCOMING_TERM });
    await page.goto("/teacher", { waitUntil: "domcontentloaded" });

    const banner = page.getByTestId("term-state-banner");
    await expect(banner).toBeVisible({ timeout: 30_000 });
    await expect(banner).toContainText("Term not yet active");
    await expect(banner).toContainText("2026-06-03");
    await expect(banner).toContainText("Grades and attendance are locked until then.");

    expect(problems, problems.join("\n")).toEqual([]);
  });

  test("ENDED shows the school-year-ended banner", async ({ page }) => {
    const problems = collectProblems(page);
    await login(page, "teacher");
    await stubDashboard(page, { termState: "ENDED", upcomingTerm: null });
    await page.goto("/teacher", { waitUntil: "domcontentloaded" });

    const banner = page.getByTestId("term-state-banner");
    await expect(banner).toBeVisible({ timeout: 30_000 });
    await expect(banner).toContainText("School year ended");
    await expect(banner).toContainText("Term-scoped writes are locked. Published grades stay readable.");

    expect(problems, problems.join("\n")).toEqual([]);
  });
});
