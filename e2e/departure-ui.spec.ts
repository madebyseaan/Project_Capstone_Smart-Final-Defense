import fs from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { login, collectProblems } from "./fixtures";

/**
 * Departure UI gate.
 *
 * The first two tests run against the real app and real data: they prove the
 * dashboard and class list still render and make no console errors.
 *
 * The fixture tests replace one API response so the new states can be seen
 * without writing to the database. They are clearly named as fixtures.
 */

const OUT = path.join(process.cwd(), "tests", "screenshots", "departures");

test.beforeAll(() => {
  fs.mkdirSync(OUT, { recursive: true });
});

function fatal(problems: string[]): string[] {
  return problems.filter((p) => !p.includes("/api/"));
}

test("admin dashboard renders (live data)", async ({ page }) => {
  const problems = collectProblems(page);
  await login(page, "admin");
  await page.goto("/admin", { waitUntil: "domcontentloaded" });

  await expect(page.getByText("Class Loads", { exact: false })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: path.join(OUT, "admin-dashboard-live.png"), fullPage: true });

  expect(fatal(problems)).toEqual([]);
});

test("teacher class list renders (live data)", async ({ page }) => {
  const problems = collectProblems(page);
  await login(page, "teacher");
  await page.goto("/teacher/records", { waitUntil: "domcontentloaded" });

  await expect(page.getByText("Subject title", { exact: false }).first()).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: path.join(OUT, "teacher-classes-live.png"), fullPage: true });

  expect(fatal(problems)).toEqual([]);
});

test("admin departures page renders (live data, empty)", async ({ page }) => {
  const problems = collectProblems(page);
  await login(page, "admin");
  await page.goto("/admin/departures", { waitUntil: "domcontentloaded" });

  await expect(page.getByText("Teacher", { exact: false }).first()).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: path.join(OUT, "admin-departures-live.png"), fullPage: true });

  expect(fatal(problems)).toEqual([]);
});

test("UI FIXTURE â€” departure alert on the admin dashboard", async ({ page }) => {
  await page.route("**/api/admin/dashboard", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.attention = { ...(json.attention ?? {}), departedNeedingTeacher: 2, scheduledDepartures: 1 };
    await route.fulfill({ response, json });
  });

  await login(page, "admin");
  await page.goto("/admin", { waitUntil: "domcontentloaded" });

  await expect(page.getByText("Classes left without a teacher after a departure")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Teacher departures scheduled to apply")).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: path.join(OUT, "admin-departure-alert-fixture.png"), fullPage: true });
});

test("UI FIXTURE â€” successor sees the continuing note", async ({ page }) => {
  await page.route("**/api/grades/my-classes", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    if (Array.isArray(json) && json[0]) {
      json[0].continuingFrom = {
        predecessorName: "Navarro, Juan",
        effectiveAt: "2026-11-30T00:00:00.000Z",
        term: "T2",
      };
    }
    await route.fulfill({ response, json });
  });

  await login(page, "teacher");
  await page.goto("/teacher/records", { waitUntil: "domcontentloaded" });

  await expect(page.getByText(/Continuing from/).first()).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: path.join(OUT, "teacher-continuing-fixture.png"), fullPage: true });
});


