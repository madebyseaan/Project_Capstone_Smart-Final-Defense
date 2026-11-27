import { test, expect, type Page } from "@playwright/test";
import { collectProblems } from "../../fixtures";

/**
 * Phase 1 gate — microservice configuration.
 *
 * Runs only against the isolated offline rig (loopback stubs + *_test DB).
 * Proves the app uses the configured env URLs, not hardcoded dev defaults,
 * and that AIMS stays fail-soft.
 */

const AIMS_CONTROL = process.env.AIMS_CONTROL ?? "http://127.0.0.1:5997";

// Pre-existing rig defect (also fails offline-grading-mode on the untouched
// baseline): the EnrollPro stub has no /integration/media/photo-urls route, so
// the frontend logs one 502. Phase 1 must not mask new errors, so only this
// exact endpoint and its matching browser console line are allowlisted.
const PRE_EXISTING_PHOTO_URL_502 = "/api/integration/media/photo-urls";

function unexpectedProblems(problems: string[]): string[] {
  const hasPhotoUrl502 = problems.some((problem) => problem.includes(PRE_EXISTING_PHOTO_URL_502));
  return problems.filter((problem) => {
    if (problem.includes(PRE_EXISTING_PHOTO_URL_502)) return false;
    if (hasPhotoUrl502 && problem.startsWith("console: Failed to load resource") && problem.includes("502")) {
      return false;
    }
    return true;
  });
}

const ADMIN = {
  id: process.env.SMART_TEST_ADMIN_EMAIL ?? "rig.admin@example.test",
  pw: process.env.SMART_TEST_ADMIN_PASSWORD ?? "RigPass123!",
};

async function setAimsMode(mode: string): Promise<void> {
  const res = await fetch(`${AIMS_CONTROL}/_control/mode`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
  });
  expect(res.ok).toBe(true);
}

async function loginAdmin(page: Page): Promise<void> {
  await page.goto("/login/admin", { waitUntil: "domcontentloaded" });
  await page.locator("input").nth(0).fill(ADMIN.id);
  await page.locator("input").nth(1).fill(ADMIN.pw);
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL((u) => !u.toString().includes("/login"), { timeout: 30_000 });
}

function serviceCard(page: Page, name: string) {
  return page
    .locator("div.rounded-lg.border")
    .filter({ has: page.getByText(name, { exact: true }) })
    .first();
}

test.describe("phase 1 — microservice configuration", () => {
  test.beforeEach(async () => {
    await setAimsMode("online");
  });

  test.afterEach(async () => {
    await setAimsMode("online");
  });

  test("admin health renders configured loopback URLs for all services", async ({ page }) => {
    const problems = collectProblems(page);

    await loginAdmin(page);
    await page.goto("/admin/health", { waitUntil: "domcontentloaded" });
    await expect(page.getByText("External Services")).toBeVisible();

    await expect(serviceCard(page, "EnrollPro")).toContainText("HEALTHY");
    await expect(serviceCard(page, "Atlas")).toContainText("HEALTHY");
    await expect(serviceCard(page, "AIMS")).toContainText("HEALTHY");

    await expect(serviceCard(page, "EnrollPro")).toContainText("127.0.0.1:5999");
    await expect(serviceCard(page, "Atlas")).toContainText("127.0.0.1:5998");
    await expect(serviceCard(page, "AIMS")).toContainText("127.0.0.1:5997");

    expect(unexpectedProblems(problems), problems.join("\n")).toEqual([]);
  });

  test("AIMS outage degrades only AIMS, then recovers", async ({ page }) => {
    const problems = collectProblems(page);

    await loginAdmin(page);
    await page.goto("/admin/health", { waitUntil: "domcontentloaded" });
    await expect(serviceCard(page, "AIMS")).toContainText("HEALTHY");

    await setAimsMode("error500");
    await page.getByRole("button", { name: /Refresh/ }).click();
    await expect(serviceCard(page, "AIMS")).toContainText("DOWN", { timeout: 30_000 });
    await expect(serviceCard(page, "EnrollPro")).toContainText("HEALTHY");
    await expect(serviceCard(page, "Atlas")).toContainText("HEALTHY");

    await setAimsMode("online");
    await page.getByRole("button", { name: /Refresh/ }).click();
    await expect(serviceCard(page, "AIMS")).toContainText("HEALTHY", { timeout: 30_000 });

    expect(unexpectedProblems(problems), problems.join("\n")).toEqual([]);
  });

  test("sync status reports effective configured sources, not hardcoded hosts", async ({ page }) => {
    await loginAdmin(page);
    const token = await page.evaluate(() => sessionStorage.getItem("token_admin"));
    expect(token).toBeTruthy();

    const res = await page.request.get("/api/sync/status", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.ok()).toBe(true);

    const body = await res.json();
    expect(body.sources.enrollpro).toMatch(/^http:\/\/127\.0\.0\.1:5999\/api$/);
    expect(body.sources.atlas).toMatch(/^http:\/\/127\.0\.0\.1:5998\/api\/v1$/);

    const raw = JSON.stringify(body);
    expect(raw).not.toContain("dev-jegs");
    expect(raw).not.toContain("njgrm");
    expect(raw).not.toContain("100.92.245.14");
  });

  test("CSRF cookie is issued and admin login still works", async ({ page }) => {
    await page.goto("/login/admin", { waitUntil: "domcontentloaded" });
    await page.request.get("/api/health");

    const cookies = await page.context().cookies();
    const csrf = cookies.find((cookie) => cookie.name === "x-csrf-token");
    expect(csrf).toBeTruthy();
    expect(csrf!.value.split(".")).toHaveLength(3);
    expect(csrf!.value).not.toContain("csrf-fallback-secret");

    await loginAdmin(page);
    await expect(page).not.toHaveURL(/\/login/);
  });
});
