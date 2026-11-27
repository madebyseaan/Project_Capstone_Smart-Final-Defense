import { test, expect, type Page } from "@playwright/test";

/**
 * EnrollPro is the password source of truth for TEACHER accounts.
 *
 * These checks run against the isolated rig and prove:
 *  - a teacher can sign in when EnrollPro accepts the password;
 *  - the local `password123`/seed hash is NOT accepted when EnrollPro rejects;
 *  - a teacher gets a clear 503 (not a local bypass) when EnrollPro is offline;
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

async function control(path: string, body: Record<string, string>): Promise<void> {
  const res = await fetch(`${CONTROL}${path}`, {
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
  });

  test("teacher signs in when EnrollPro accepts the password", async ({ page }) => {
    const res = await login(page, TEACHER, "TEACHER");
    expect(res.status(), await res.text()).toBe(200);
    const body = await res.json();
    expect(body.token).toBeTruthy();
    expect(body.user?.role).toBe("TEACHER");
  });

  test("teacher is rejected when EnrollPro rejects, even with the local hash", async ({ page }) => {
    await setAuthMode("reject");
    const res = await login(page, TEACHER, "TEACHER");
    expect(res.status()).toBe(401);
    const body = await res.json();
    expect(body.token).toBeUndefined();
    expect(body.message).toMatch(/Invalid username or password/i);
  });

  test("teacher gets 503 when EnrollPro is unreachable; no local bypass", async ({ page }) => {
    await setMode("error500");
    const res = await login(page, TEACHER, "TEACHER");
    expect(res.status()).toBe(503);
    const body = await res.json();
    expect(body.code).toBe("ENROLLPRO_UNAVAILABLE");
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
