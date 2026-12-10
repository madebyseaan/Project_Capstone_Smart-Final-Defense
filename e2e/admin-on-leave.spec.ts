import { test, expect } from "@playwright/test";
import { login, collectProblems } from "./fixtures";

const SHOT_DIR = "docs/regression/2026-12-09/fix-04";

/**
 * Read-only admin users check for the EnrollPro 2026-12-08 on-leave contract.
 *
 * One `/api/admin/users` row is rewritten in flight so an ON_LEAVE teacher can
 * be seen without writing to the database. Nothing is submitted.
 */
test("admin users: ON_LEAVE details render in the user cell", async ({ page }, testInfo) => {
  const problems = collectProblems(page);
  let teacherName = "";
  let teacherEmail = "";

  await page.route("**/api/admin/users**", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const users: any[] = Array.isArray(json?.users) ? json.users : [];
    const target = users.find((u) => u?.role === "TEACHER" && u?.email);
    if (target) {
      teacherName = `${target.firstName ?? ""} ${target.lastName ?? ""}`.trim();
      teacherEmail = String(target.email);
      target.enrollpro = {
        ...(target.enrollpro ?? {}),
        serviceStatus: "ON_LEAVE",
        serviceEffectiveDate: "2026-12-07",
        serviceUntilDate: "2027-03-31",
        serviceRemarks: "Maternity leave",
        serviceEvidencePaths: ["/uploads/leave.pdf"],
        serviceStatusChangedAt: "2026-12-07T02:15:00.000Z",
      };
    }
    await route.fulfill({ response, json });
  });

  await login(page, "admin");
  const usersLoaded = page.waitForResponse((r) => r.url().includes("/api/admin/users"));
  await page.goto("/admin/users", { waitUntil: "domcontentloaded" });
  await usersLoaded;

  expect(teacherName, "the fixture needs a TEACHER row in /api/admin/users").not.toBe("");

  await page.getByPlaceholder("Search users...").fill(teacherEmail);

  const row = page.locator("table tbody tr", { hasText: teacherName }).first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await expect(row.getByText("On leave", { exact: true })).toBeVisible();
  await expect(row).toContainText("2026-12-07 → 2027-03-31");
  await expect(row).toContainText("Maternity leave");
  await expect(row).toContainText("1 document");
  await expect(row.locator('p[title*="leave.pdf"]')).toBeVisible();

  await page.screenshot({ path: `${SHOT_DIR}/on-leave-row.png`, fullPage: false });

  // Let any in-flight intercepted /api/admin/users request settle before teardown,
  // otherwise Playwright reports "route.fetch: Test ended" as an out-of-test error.
  await page.unrouteAll({ behavior: "ignoreErrors" });

  const relevant = problems.filter((problem) => {
    if (problem.startsWith("api ")) {
      return (
        !problem.includes("/api/integration/media/photo-urls") &&
        !problem.includes("/api/admin/settings/public") &&
        !problem.includes("/uploads/")
      );
    }
    if (problem.startsWith("console: Failed to load resource") && problem.includes("502")) {
      return false;
    }
    return true;
  });
  await testInfo.attach("console-and-api-problems", {
    body: relevant.join("\n") || "none",
    contentType: "text/plain",
  });
  expect(relevant).toEqual([]);
});
