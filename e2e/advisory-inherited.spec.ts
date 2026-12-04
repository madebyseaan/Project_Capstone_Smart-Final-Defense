/**
 * advisory-inherited.spec.ts — the inheriting adviser sees the hand-over
 * indicator on My Advisory.
 *
 * Requires a short-lived teacher session JSON ({ token, user }) in
 * SMART_TEST_INHERITED_SESSION_FILE. The file is skipped when the env var is
 * absent so the default suite stays read-only and account-free.
 *
 * Run:
 *   $env:SMART_TEST_INHERITED_SESSION_FILE="C:\path\session.json"
 *   pnpm exec playwright test e2e/advisory-inherited.spec.ts
 */
import fs from "node:fs";
import { test, expect, type Page } from "@playwright/test";

const sessionFile = process.env.SMART_TEST_INHERITED_SESSION_FILE;
const session = sessionFile && fs.existsSync(sessionFile)
  ? (JSON.parse(fs.readFileSync(sessionFile, "utf8").replace(/^\uFEFF/, "")) as {
      token: string;
      user: Record<string, unknown>;
    })
  : null;

test.skip(!session, "SMART_TEST_INHERITED_SESSION_FILE is not set");

async function signIn(page: Page) {
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await page.evaluate((payload) => {
    sessionStorage.setItem("token_teacher", payload.token);
    sessionStorage.setItem("user_teacher", JSON.stringify(payload.user));
    sessionStorage.setItem("token", payload.token);
    sessionStorage.setItem("user", JSON.stringify(payload.user));
    localStorage.setItem("smart_active_portal", "teacher");
  }, session!);
  await page.goto("/teacher/advisory", { waitUntil: "domcontentloaded" });
}

function trackProblems(page: Page) {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text().slice(0, 200)}`);
  });
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message.slice(0, 200)}`));
  page.on("response", (response) => {
    if (response.url().includes("/api/") && response.status() >= 400) {
      problems.push(`api ${response.status()}: ${response.url().replace("http://localhost:5173", "")}`);
    }
  });
  return problems;
}

test("desktop: the indicator sits inside the advisory card", async ({ page }) => {
  const problems = trackProblems(page);
  await signIn(page);

  const banner = page.locator('[data-testid="advisory-inherited-banner"]:visible');
  await expect(banner).toHaveCount(1, { timeout: 30_000 });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Advisory inherited");
  await expect(banner).toContainText("NATHANIEL JOSE DE LEON");
  await expect(banner).toContainText("1000010");

  fs.mkdirSync("tests/screenshots", { recursive: true });
  await page.screenshot({ path: "tests/screenshots/advisory-inherited.png", fullPage: true });

  expect(problems).toEqual([]);
});

test("mobile: the indicator sits inside the advisory summary card", async ({ page }) => {
  const problems = trackProblems(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);

  const banner = page.locator('[data-testid="advisory-inherited-banner"]:visible');
  await expect(banner).toHaveCount(1, { timeout: 30_000 });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Advisory inherited");

  await page.screenshot({ path: "tests/screenshots/advisory-inherited-mobile.png", fullPage: true });

  expect(problems).toEqual([]);
});
