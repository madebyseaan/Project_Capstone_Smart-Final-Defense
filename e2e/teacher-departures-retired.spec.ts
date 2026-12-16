import { test, expect } from "@playwright/test";
import { login, collectProblems } from "./fixtures";

/**
 * FIX-07a — the admin manual departure form offers the retirement reasons.
 *
 * Read-only: it opens the page, asserts the reason options and leaves. Nothing
 * is submitted and no API write is made.
 */

test("admin departure reason offers Retired and Retired / Resigned", async ({ page }) => {
  const problems = collectProblems(page);

  await login(page, "admin");
  await page.goto("/admin/departures", { waitUntil: "domcontentloaded" });

  await expect(
    page.getByRole("heading", { name: "Teacher Departures", exact: false }),
  ).toBeVisible({ timeout: 30_000 });

  // The reason select is the one carrying the RETIRED option.
  const reasonSelect = page.locator('select:has(option[value="RETIRED"])');
  await expect(reasonSelect).toHaveCount(1);

  const values = await reasonSelect
    .locator("option")
    .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
  expect(values).toContain("RETIRED");
  expect(values).toContain("RETIRED_OR_RESIGNED");
  // Existing reasons unchanged.
  for (const existing of ["RESIGNED", "LEFT", "DECEASED", "OTHER"]) {
    expect(values).toContain(existing);
  }

  const labels = await reasonSelect.locator("option").allTextContents();
  expect(labels.map((label) => label.trim())).toContain("Retired");
  expect(labels.map((label) => label.trim())).toContain("Retired / Resigned");
  expect(labels.map((label) => label.trim())).toContain("Resigned");

  expect(problems).toEqual([]);
});
