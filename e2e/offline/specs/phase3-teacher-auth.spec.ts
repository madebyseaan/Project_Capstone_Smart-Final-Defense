import { test, expect, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * EnrollPro is the password source of truth for TEACHER accounts.
 *
 * These checks run against the isolated rig and prove:
 *  - EnrollPro accepting the password signs the teacher in and records the
 *    verification time;
 *  - EnrollPro rejecting the password rejects the teacher even with a local hash;
 *  - a short EnrollPro outage is survivable for a recently verified teacher
 *    (offline grace window);
 *  - a teacher who was never verified cannot use the local hash during an outage;
 *  - ADMIN local accounts still work during an EnrollPro outage.
 */
const CONTROL = process.env.EP_STUB_CONTROL ?? "http://127.0.0.1:5999";
const TEACHER = {
  id: process.env.SMART_TEST_TEACHER_EMAIL ?? "rig.teacher@example.test",
  pw: process.env.SMART_TEST_TEACHER_PASSWORD ?? "RigPass123!",
};
const ADMIN = {
  id: process.env.SMART_TEST_ADMIN_EMAIL ?? "rig.admin@example.test",
  pw: process.env.SMART_TEST_ADMIN_PASSWORD ?? "RigPass123!",
};

const requireFromServer = createRequire(path.join(process.cwd(), "server", "package.json"));
const { PrismaClient } = requireFromServer("@prisma/client");
const { PrismaPg } = requireFromServer("@prisma/adapter-pg");
const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

async function setTeacherLastVerified(at: Date | null): Promise<void> {
  await prisma.user.updateMany({
    where: { role: "TEACHER", OR: [{ username: TEACHER.id }, { email: TEACHER.id }] },
    data: { lastEnrollProAuthAt: at },
  });
}

async function control(urlPath: string, body: Record<string, string>): Promise<void> {
  const res = await fetch(`${CONTROL}${urlPath}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.ok).toBe(true);
}

const setMode = (mode: string) => control("/_control/mode", { mode });
const setAuthMode = (mode: string) => control("/_control/auth", { mode });

function login(page: Page, creds: { id: string; pw: string }, portal: "TEACHER" | "ADMIN") {
  return page.request.post("/api/auth/login", {
    data: { email: creds.id, password: creds.pw, portal },
  });
}

test.describe("teacher auth — EnrollPro SSOT", () => {
  test.beforeEach(async () => {
    await setMode("online");
    await setAuthMode("accept");
  });

  test.afterAll(async () => {
    await setMode("online");
    await setAuthMode("accept");
    await prisma.$disconnect();
  });

  test("never-verified teacher gets 503 when EnrollPro is unreachable; no local bypass", async ({ page }) => {
    await setTeacherLastVerified(null);
    await setMode("error500");

    const res = await login(page, TEACHER, "TEACHER");
    expect(res.status()).toBe(503);
    const body = await res.json();
    expect(body.code).toBe("ENROLLPRO_UNAVAILABLE");
  });

  test("login screen shows the EnrollPro outage banner", async ({ page }) => {
    await setTeacherLastVerified(null);
    await setMode("error500");

    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await page.locator("input").nth(0).fill(TEACHER.id);
    await page.locator("input").nth(1).fill(TEACHER.pw);
    await page.locator('button[type="submit"]').first().click();

    const alert = page.getByRole("alert");
    await expect(alert).toContainText("EnrollPro is temporarily unavailable");
    await expect(alert).toContainText("Teacher sign-in needs EnrollPro");
    await expect(page).toHaveURL(/\/login/);
  });

  test("teacher signs in when EnrollPro accepts and records the verification time", async ({ page }) => {
    const res = await login(page, TEACHER, "TEACHER");
    expect(res.status(), await res.text()).toBe(200);
    const body = await res.json();
    expect(body.token).toBeTruthy();
    expect(body.user?.role).toBe("TEACHER");

    const stored = await prisma.user.findFirst({
      where: { role: "TEACHER", OR: [{ username: TEACHER.id }, { email: TEACHER.id }] },
      select: { lastEnrollProAuthAt: true },
    });
    expect(stored?.lastEnrollProAuthAt).toBeTruthy();
  });

  test("teacher is rejected when EnrollPro rejects, even with a recent local hash", async ({ page }) => {
    await setAuthMode("reject");
    const res = await login(page, TEACHER, "TEACHER");
    expect(res.status()).toBe(401);
    const body = await res.json();
    expect(body.token).toBeUndefined();
    expect(body.message).toMatch(/Invalid username or password/i);
  });

  test("recently verified teacher can use the offline grace window", async ({ page }) => {
    await setMode("error500");
    const res = await login(page, TEACHER, "TEACHER");
    expect(res.status(), await res.text()).toBe(200);
    const body = await res.json();
    expect(body.token).toBeTruthy();
  });

  test("admin local login still works while EnrollPro is unreachable", async ({ page }) => {
    await setMode("error500");
    const res = await login(page, ADMIN, "ADMIN");
    expect(res.status(), await res.text()).toBe(200);
    const body = await res.json();
    expect(body.token).toBeTruthy();
    expect(body.user?.role).toBe("ADMIN");
  });
});
