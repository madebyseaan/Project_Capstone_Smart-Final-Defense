import { test, expect, type Page } from "@playwright/test";

/**
 * S3 — rollover guard (the safety case).
 *
 * EnrollPro announces a NEW active school year while the outgoing year still
 * has unfinalized sections. SMART must fail closed:
 *  - keep the outgoing year active (locked, not archived)
 *  - report the rollover as blocked
 *  - leave the blocker visible in Rollover Status
 *
 * The old version of this spec expected SMART to activate the new year even
 * with an unfinalized section. That contradicts the documented rollover guard
 * (`locked_not_archived`) and has been failing since the guard landed.
 *
 * Convergence after a *finalized* outgoing year needs a finalized fixture and
 * is tracked as a follow-up.
 */
const CONTROL = process.env.EP_STUB_CONTROL ?? "http://127.0.0.1:5999";
const ADMIN = {
  id: process.env.SMART_TEST_ADMIN_EMAIL ?? "rig.admin@example.test",
  pw: process.env.SMART_TEST_ADMIN_PASSWORD ?? "RigPass123!",
};
const REGISTRAR = {
  id: process.env.SMART_TEST_REGISTRAR_EMAIL ?? "rig.registrar@example.test",
  pw: process.env.SMART_TEST_REGISTRAR_PASSWORD ?? "RigPass123!",
};

async function setMode(mode: string): Promise<void> {
  const res = await fetch(`${CONTROL}/_control/mode`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
  });
  expect(res.ok).toBe(true);
}

async function switchStubYear(): Promise<void> {
  const res = await fetch(`${CONTROL}/_control/year`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: 900004, label: "2090-2091", activeTerm: "T1" }),
  });
  expect(res.ok).toBe(true);
}

async function loginApi(page: Page, creds: { id: string; pw: string }): Promise<string> {
  const res = await page.request.post("/api/auth/login", {
    data: { email: creds.id, password: creds.pw },
  });
  expect(res.ok(), await res.text()).toBe(true);
  const body = await res.json();
  expect(body.token).toBeTruthy();
  return body.token as string;
}

/** GET /api/health sets the double-submit CSRF cookie. */
async function getCsrfToken(page: Page): Promise<string> {
  await page.request.get("/api/health");
  const cookies = await page.context().cookies();
  const token = cookies.find((cookie) => cookie.name === "x-csrf-token")?.value;
  expect(token).toBeTruthy();
  return token!;
}

test.describe("rollover guard (S3)", () => {
  test("EP announces a new year while the outgoing year is unfinalized — SMART blocks it", async ({ page }) => {
    // Baseline: fixture year A is active.
    const before = await (await page.request.get("/api/admin/settings/public")).text();
    expect(before).toContain("2088-2089");

    // 1. EnrollPro goes down; while down it announces year B.
    await setMode("hang");
    await page.waitForTimeout(1200);
    await switchStubYear();
    await setMode("online");

    // 2. Run one unified sync as admin. This is deterministic — no dependency
    //    on the 10-minute scheduler or on a page-load recovery probe.
    const adminToken = await loginApi(page, ADMIN);
    const csrf = await getCsrfToken(page);
    const syncRes = await page.request.post("/api/admin/system/sync/run", {
      headers: { Authorization: `Bearer ${adminToken}`, "x-csrf-token": csrf },
    });
    expect(syncRes.ok(), await syncRes.text()).toBe(true);
    const syncBody = await syncRes.json();

    // 3. The guard must report the rollover as blocked, with the reason.
    expect(syncBody.result.enrollpro?.rolloverBlocked).toBe(true);
    const errors: string[] = syncBody.result.enrollpro?.errors ?? [];
    expect(errors.join("\n")).toMatch(/Rollover blocked/i);
    expect(errors.join("\n")).toMatch(/unfinalized/i);

    // 4. SMART stays on the outgoing year — no partial activation.
    const after = await (await page.request.get("/api/admin/settings/public")).text();
    expect(after).toContain('"currentSchoolYear":"2088-2089"');
    expect(after).not.toContain('"currentSchoolYear":"2090-2091"');

    // 5. The registrar view agrees on the orientation: the outgoing year is
    //    still current, and the announced year is the pending/previous one.
    const registrarToken = await loginApi(page, REGISTRAR);
    const statusRes = await page.request.get("/api/registrar/rollover-status", {
      headers: { Authorization: `Bearer ${registrarToken}` },
    });
    expect(statusRes.ok()).toBe(true);
    const status = await statusRes.json();
    expect(status.currentSY.label).toBe("2088-2089");
    expect(status.previousYear?.label).toBe("2090-2091");
  });

  test.afterAll(async () => {
    await setMode("online");
  });
});
