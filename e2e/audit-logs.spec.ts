import { test, expect } from "@playwright/test";
import { login, collectProblems } from "./fixtures";

const SHOT_DIR = "artifacts/audit-fix/e2e";

/**
 * Read-only audit page checks: the 100-row cap, duplicate staff rows,
 * duplicate React keys, filter-page reset, and the dashboard action labels.
 *
 * The dev stack (pm2 server + client) must be running; the suite is read-only
 * apart from the login audit row, matching the rest of e2e/.
 */
test("audit logs: pagination, filters, staff dedupe, dashboard labels", async ({ page }, testInfo) => {
  const problems = collectProblems(page);

  await login(page, "admin");
  await page.goto("/admin/logs");
  await expect(page.getByText(/matching events|matching event/)).toBeVisible({ timeout: 20_000 });

  const rows = page.locator("table tbody tr");
  const footer = page.getByText(/Showing \d+ to \d+ of \d+ results/);

  // Baseline server pagination: 10 rows by default.
  await expect(rows).toHaveCount(10);
  await expect(footer).toContainText("Showing 1 to 10 of");
  const totalText = (await footer.textContent()) ?? "";
  const total = Number(totalText.match(/of (\d+) results/)?.[1] ?? "0");
  test.skip(total <= 100, "Needs more than 100 audit rows to prove the old cap is gone");
  await page.screenshot({ path: `${SHOT_DIR}/01-logs-page1.png`, fullPage: false });

  const firstPageFirstRow = await rows.first().innerText();

  // Page 2 must fetch a different server window.
  await page.getByRole("button", { name: "Go to page 2", exact: true }).click();
  await expect(footer).toContainText("Showing 11 to 20 of");
  const page2FirstRow = await rows.first().innerText();
  expect(page2FirstRow).not.toBe(firstPageFirstRow);
  await page.screenshot({ path: `${SHOT_DIR}/02-page2.png`, fullPage: false });

  // Rows-per-page 50 resets to page 1 and loads 50 rows.
  await page.getByRole("combobox").last().click();
  await page.getByRole("option", { name: "50" }).click();
  await expect(rows).toHaveCount(50);
  await expect(footer).toContainText("Showing 1 to 50 of");
  await page.screenshot({ path: `${SHOT_DIR}/03-rows50.png`, fullPage: false });

  // A filter must reset the page and show only failures.
  await page.getByRole("combobox", { name: "Result" }).click();
  await page.getByRole("option", { name: "Failure" }).click();
  await expect(footer).toContainText("Showing 1 to");
  const failedRows = page.locator("table tbody tr");
  const failedCount = await failedRows.count();
  expect(failedCount).toBeGreaterThan(0);
  for (let i = 0; i < failedCount; i += 1) {
    await expect(failedRows.nth(i)).toContainText(/Failed/);
  }
  await page.screenshot({ path: `${SHOT_DIR}/04-failure-filter.png`, fullPage: false });

  await page.getByRole("button", { name: "Reset filters" }).click();
  await expect(footer).toContainText("Showing 1 to 50 of");

  // Audit-of-audit: /admin/logs writes a VIEW row, and the action filter
  // exposes it with the human label rather than the raw enum value.
  await page.getByRole("combobox", { name: "Action" }).click();
  await page.getByRole("option", { name: "Viewed" }).click();
  await expect(page.locator("table tbody tr").first()).toContainText(/Viewed audit logs/);
  await page.screenshot({ path: `${SHOT_DIR}/05b-viewed-filter.png`, fullPage: false });
  await page.getByRole("button", { name: "Reset filters" }).click();
  await expect(footer).toContainText("Showing 1 to 50 of");

  // Staff activity: one row per person (the old facet query duplicated users).
  await page.getByRole("tab", { name: "Staff activity" }).click();
  await expect(page.getByRole("heading", { name: "Staff activity" })).toBeVisible();
  const staffRows = page.locator("table tbody tr");
  const staffCount = await staffRows.count();
  expect(staffCount).toBeGreaterThan(0);
  const names: string[] = [];
  for (let i = 0; i < staffCount; i += 1) {
    const name = await staffRows.nth(i).locator("td").first().locator("p").first().innerText();
    names.push(name.trim());
  }
  expect(new Set(names).size).toBe(names.length);
  await page.screenshot({ path: `${SHOT_DIR}/05-staff-tab.png`, fullPage: false });

  // Dashboard copy: no "Logind"/"Configd"/"Logoutd".
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Admin Dashboard" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/Logind|Configd|Logoutd/)).toHaveCount(0);
  await page.screenshot({ path: `${SHOT_DIR}/06-dashboard.png`, fullPage: false });

  // The only expected failures while EnrollPro is offline are the media/theme
  // calls. Anything else is a regression. The browser's console 502 message
  // does not include the URL, so it is allowed only for that generic 502 line;
  // the API checks below still catch any 5xx from our own endpoints.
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
