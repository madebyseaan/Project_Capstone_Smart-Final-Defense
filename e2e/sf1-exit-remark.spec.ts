import { test, expect } from "@playwright/test";
import { collectProblems, login } from "./fixtures";

/**
 * FIX-05b — a deceased learner stays on SF1 with the DRP remark.
 *
 * Read-only: the SF1 payload is intercepted (no server-side dependency on a
 * real exit). The register rendering and the DRP cell are the contract.
 */

const YEAR = "2025-2026";

const sf1Payload = {
  section: {
    id: "sec-sf1-exit",
    name: "Sampaguita",
    gradeLevel: "GRADE_7",
    schoolYear: YEAR,
    adviserName: "Adviser, Test",
  },
  schoolSettings: {
    schoolName: "Test School",
    schoolId: "000000",
    division: "Test Division",
    region: "Test Region",
    district: "Test District",
  },
  students: [
    {
      index: 1,
      lrn: "136000000001",
      lastName: "Enrolled",
      firstName: "Learner",
      middleName: "A",
      gender: "Male",
      birthDate: "2013-01-10",
      ageAsOfJune: 12,
      birthPlace: "Test City",
      motherTongue: "Tagalog",
      ipCommunity: "-",
      religion: "-",
      address: { houseStreet: "1 Test St", barangay: "Poblacion", municipality: "Test City", province: "Test Province" },
      fatherName: "Father",
      motherName: "Mother",
      guardianName: "Guardian",
      guardianContact: "09170000000",
      remarks: [],
      enrollmentStatus: "ENROLLED",
    },
    {
      index: 2,
      lrn: "136000000002",
      lastName: "Exit",
      firstName: "Deceased",
      middleName: "B",
      gender: "Female",
      birthDate: "2013-02-11",
      ageAsOfJune: 12,
      birthPlace: "Test City",
      motherTongue: "Tagalog",
      ipCommunity: "-",
      religion: "-",
      address: { houseStreet: "2 Test St", barangay: "Poblacion", municipality: "Test City", province: "Test Province" },
      fatherName: "Father",
      motherName: "Mother",
      guardianName: "Guardian",
      guardianContact: "09170000000",
      remarks: ["DRP"],
      enrollmentStatus: "DROPPED",
      exitReason: "DECEASED",
      exitEffectiveDate: "2026-11-20T00:00:00.000Z",
    },
  ],
  summary: { maleCount: 1, femaleCount: 1, totalCount: 2 },
  source: "local",
};

test.describe("SF1 — recorded exit", () => {
  test("the deceased learner renders on the register with DRP", async ({ page }) => {
    const problems = collectProblems(page);

    await login(page, "registrar");

    await page.route("**/api/registrar/forms/sf1/*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(sf1Payload),
      });
    });

    await page.goto("/registrar/forms", { waitUntil: "domcontentloaded" });

    const sectionSelect = page.locator("#forms-section");
    await expect(sectionSelect).toBeEnabled({ timeout: 30_000 });
    await sectionSelect.click();
    const firstOption = page.getByRole("option").first();
    await expect(firstOption).toBeVisible();
    await firstOption.click();

    const sf1Row = page
      .locator("div")
      .filter({ hasText: "School Register" })
      .filter({ has: page.getByRole("button", { name: "Preview" }) })
      .last();
    await expect(sf1Row).toBeVisible();
    await sf1Row.getByRole("button", { name: "Preview" }).click();

    await expect(page.getByRole("heading", { name: "SF1 - School Register" })).toBeVisible({
      timeout: 15_000,
    });

    const deceasedRow = page.locator("tbody tr").filter({ hasText: "Exit, Deceased" });
    await expect(deceasedRow).toHaveCount(1);
    await expect(deceasedRow).toBeVisible();
    await expect(deceasedRow.getByText("DRP", { exact: true })).toBeVisible();

    const enrolledRow = page.locator("tbody tr").filter({ hasText: "Enrolled, Learner" });
    await expect(enrolledRow).toHaveCount(1);
    await expect(enrolledRow.getByText("DRP", { exact: true })).toHaveCount(0);

    expect(problems, problems.join("\n")).toEqual([]);
  });
});
