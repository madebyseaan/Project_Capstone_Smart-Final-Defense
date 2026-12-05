import { test, expect } from "@playwright/test";
import { login, collectProblems } from "./fixtures";

const SHOT_DIR = "artifacts/audit-fix/e2e";

/**
 * Deterministic partial-sync dashboard labels. The real dependency state is
 * not reliable for a gate (EnrollPro/ATLAS may be up or down), so the dashboard
 * payload is mutated in-flight. The pure classifier is covered by
 * server/src/__tests__/sync-partial.test.ts.
 */
test("admin dashboard shows a partial sync, not a false 'fresh'", async ({ page }) => {
  const problems = collectProblems(page);
  await login(page, "admin");

  await page.route("**/api/admin/dashboard", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.systemStatus = {
      ...json.systemStatus,
      syncStatus: "fresh",
      minutesSinceLastSync: 3,
      partial: true,
      partialReason: "EnrollPro offline",
    };
    await route.fulfill({ response, json });
  });

  await page.goto("/admin");
  await expect(page.getByText(/Partial/)).toBeVisible({ timeout: 20_000 });
  await expect(
    page.getByText(/Partial\s*[\u2014\u2013-]\s*EnrollPro offline/),
  ).toBeVisible();
  await page.screenshot({ path: `${SHOT_DIR}/07-admin-partial.png`, fullPage: false });

  const relevant = problems.filter(
    (p) =>
      !p.includes("/api/integration/media/photo-urls") &&
      !p.includes("/uploads/") &&
      !(p.startsWith("console: Failed to load resource") && p.includes("502")),
  );
  expect(relevant).toEqual([]);
});

test("registrar dashboard shows a partial sync, not a false 'Fresh'", async ({ page }) => {
  const problems = collectProblems(page);
  await login(page, "registrar");

  await page.route("**/api/registrar/dashboard", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.sync = {
      ...json.sync,
      status: "fresh",
      isStale: false,
      minutesSinceLastSync: 3,
      partial: true,
      partialReason: "EnrollPro offline",
    };
    await route.fulfill({ response, json });
  });

  await page.goto("/registrar");
  await expect(page.getByText(/Partial/)).toBeVisible({ timeout: 20_000 });
  await expect(
    page.getByText(/Partial\s*[\u2014\u2013-]\s*EnrollPro offline/),
  ).toBeVisible();
  await page.screenshot({ path: `${SHOT_DIR}/08-registrar-partial.png`, fullPage: false });

  const relevant = problems.filter(
    (p) =>
      !p.includes("/api/integration/media/photo-urls") &&
      !p.includes("/uploads/") &&
      !(p.startsWith("console: Failed to load resource") && p.includes("502")),
  );
  expect(relevant).toEqual([]);
});
