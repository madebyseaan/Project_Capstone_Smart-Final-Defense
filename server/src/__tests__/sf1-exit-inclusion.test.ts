/**
 * sf1-exit-inclusion.test.ts — FIX-05b/05b2: the deceased learner stays on SF1.
 *
 * Locks the contract of GET /registrar/forms/sf1/:sectionId and
 * GET /registrar/export/sf1/:sectionId:
 *   - ENROLLED learners are unchanged;
 *   - a DROPPED learner with exitReason (DECEASED) is included, with DRP;
 *   - a plain DROPPED learner (no exit reason) stays excluded;
 *   - TRANSFERRED stays excluded.
 *
 * FIX-06: with no template on disk the export answers 503 SF1_TEMPLATE_MISSING
 * naming the expected path (never a generated fallback workbook). That case is
 * asserted first, then the spec writes a minimal stand-in and removes it
 * afterwards — the rule under test (inclusion + row mapping) is
 * template-independent.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import request from "supertest";
import ExcelJS from "exceljs";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import registrarRoutes from "../routes/registrar";

const YEAR = "2092-2093";
const LRN_PREFIX = "LRN-SF1EXIT-";
const EXIT_DATE = "2026-11-20";

// Same resolution as the export route: server/<template>.
const EXPORT_TEMPLATE_PATH = path.resolve(
  __dirname,
  "../routes/registrar",
  "../../../School Form 1 (SF 1) School Register.xlsx",
);
// A real DepEd template may already be installed locally; then the missing-template
// case is unreachable and is skipped rather than faked.
const hadRealExportTemplate = fs.existsSync(EXPORT_TEMPLATE_PATH);
let createdExportTemplate = false;

async function ensureExportTemplate(): Promise<void> {
  if (fs.existsSync(EXPORT_TEMPLATE_PATH)) return;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("SF1");
  sheet.getCell("A1").value = "School Form 1 (SF 1) — minimal test fixture";
  await workbook.xlsx.writeFile(EXPORT_TEMPLATE_PATH);
  createdExportTemplate = true;
}

function removeExportTemplate(): void {
  if (!createdExportTemplate) return;
  if (fs.existsSync(EXPORT_TEMPLATE_PATH)) fs.unlinkSync(EXPORT_TEMPLATE_PATH);
  createdExportTemplate = false;
}

const app = express();
app.use(express.json());
app.use("/api/registrar", registrarRoutes);

let registrarToken = "";
let sectionId = "";
const userIds: string[] = [];
const lrnByLabel: Record<string, string> = {};

beforeAll(async () => {
  await prisma.student.deleteMany({ where: { lrn: { startsWith: LRN_PREFIX } } });
  await prisma.section.deleteMany({ where: { name: { startsWith: "SF1 Exit Section " } } });

  const suffix = Date.now();
  const registrar = await prisma.user.create({
    data: {
      username: `reg-sf1exit-${suffix}`,
      password: "hashed",
      role: "REGISTRAR",
      status: "ACTIVE",
      firstName: "Reg",
      lastName: "Register",
    },
  });
  userIds.push(registrar.id);
  registrarToken = signAccessToken({ id: registrar.id, username: registrar.username, role: "REGISTRAR" });

  const section = await prisma.section.create({
    data: {
      name: `SF1 Exit Section ${suffix}`,
      schoolYear: YEAR,
      gradeLevel: "GRADE_7",
      status: "ACTIVE",
    },
  });
  sectionId = section.id;

  const makeStudent = (label: string, gender: "MALE" | "FEMALE") =>
    prisma.student.create({
      data: {
        lrn: `${LRN_PREFIX}${label}-${suffix}`,
        firstName: label,
        lastName: "Register",
        gender,
      },
    });

  const enrolled = await makeStudent("ENROLLED", "MALE");
  const deceased = await makeStudent("DECEASED", "FEMALE");
  const ordinary = await makeStudent("ORDINARY", "MALE");
  const transferred = await makeStudent("TRANSFERRED", "FEMALE");
  lrnByLabel.ENROLLED = enrolled.lrn;
  lrnByLabel.DECEASED = deceased.lrn;
  lrnByLabel.ORDINARY = ordinary.lrn;
  lrnByLabel.TRANSFERRED = transferred.lrn;

  await prisma.enrollment.createMany({
    data: [
      { studentId: enrolled.id, sectionId, schoolYear: YEAR, status: "ENROLLED" },
      {
        studentId: deceased.id,
        sectionId,
        schoolYear: YEAR,
        status: "DROPPED",
        dropOutDate: new Date(`${EXIT_DATE}T00:00:00.000Z`),
        exitReason: "DECEASED",
        exitEffectiveDate: new Date(`${EXIT_DATE}T00:00:00.000Z`),
      },
      {
        studentId: ordinary.id,
        sectionId,
        schoolYear: YEAR,
        status: "DROPPED",
        dropOutDate: new Date("2026-10-01T00:00:00.000Z"),
        dropOutReason: "Family relocation",
      },
      {
        studentId: transferred.id,
        sectionId,
        schoolYear: YEAR,
        status: "TRANSFERRED",
        transferOutDate: new Date("2026-10-05T00:00:00.000Z"),
      },
    ],
  });
});

afterAll(async () => {
  await prisma.student.deleteMany({ where: { lrn: { startsWith: LRN_PREFIX } } });
  await prisma.section.deleteMany({ where: { id: sectionId } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.auditLog.deleteMany({
    where: { targetType: "Export", target: { startsWith: "SF1 Export: SF1 Exit Section " } },
  });
  removeExportTemplate();
});

describe("GET /registrar/forms/sf1 — recorded exit inclusion", () => {
  it("keeps the deceased learner on the register with DRP and excludes plain dropouts", async () => {
    const res = await request(app)
      .get(`/api/registrar/forms/sf1/${sectionId}`)
      .query({ schoolYear: YEAR })
      .set({ Authorization: `Bearer ${registrarToken}` });

    expect(res.status).toBe(200);

    const students = res.body.students as Array<Record<string, unknown>>;
    const names = students.map((row) => row.firstName);

    expect(names).toContain("ENROLLED");
    expect(names).toContain("DECEASED");
    expect(names).not.toContain("ORDINARY");
    expect(names).not.toContain("TRANSFERRED");
    expect(students).toHaveLength(2);
    expect(res.body.summary.totalCount).toBe(2);

    const deceased = students.find((row) => row.firstName === "DECEASED");
    expect(deceased).toBeTruthy();
    expect(deceased?.enrollmentStatus).toBe("DROPPED");
    expect(deceased?.remarks).toContain("DRP");
    expect(deceased?.exitReason).toBe("DECEASED");
    expect(String(deceased?.exitEffectiveDate)).toContain(EXIT_DATE);

    const enrolled = students.find((row) => row.firstName === "ENROLLED");
    expect(enrolled).toBeTruthy();
    expect(enrolled?.enrollmentStatus).toBe("ENROLLED");
    expect(enrolled?.remarks).not.toContain("DRP");
    expect(enrolled?.exitReason).toBeNull();
    expect(enrolled?.exitEffectiveDate).toBeNull();
  });

  it.skipIf(hadRealExportTemplate)(
    "returns 503 SF1_TEMPLATE_MISSING when the SF1 workbook is absent",
    async () => {
      const res = await request(app)
        .get(`/api/registrar/export/sf1/${sectionId}`)
        .set({ Authorization: `Bearer ${registrarToken}` });

      expect(res.status).toBe(503);
      expect(res.body.code).toBe("SF1_TEMPLATE_MISSING");
      expect(String(res.body.message)).toContain("School Form 1 (SF 1) School Register.xlsx");
      expect(String(res.body.message)).toContain("server");
      expect(res.body.stack).toBeUndefined();
      expect(fs.existsSync(EXPORT_TEMPLATE_PATH)).toBe(false);
    },
  );

  it("includes the deceased learner in the Excel export with DRP and excludes plain dropouts", async () => {
    await ensureExportTemplate();
    const res = await request(app)
      .get(`/api/registrar/export/sf1/${sectionId}`)
      .set({ Authorization: `Bearer ${registrarToken}` })
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => callback(null, Buffer.concat(chunks)));
      });

    expect(res.status).toBe(200);
    expect(String(res.headers["content-type"])).toContain("spreadsheetml");
    expect(Buffer.isBuffer(res.body)).toBe(true);

    const workbook = new ExcelJS.Workbook();
    // ExcelJS declares its own local `interface Buffer extends ArrayBuffer`, so
    // casting to the global Node Buffer still fails; target the method's own
    // parameter type instead (type-only, no runtime change).
    await workbook.xlsx.load(res.body as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const sheet = workbook.worksheets[0];

    // Row text as written by the exporter (LRN in column B, remarks in column Y).
    const rows = new Map<string, string>();
    sheet.eachRow((row) => {
      const lrn = String(row.getCell(2).value ?? "").trim();
      if (!lrn) return;
      const values: string[] = [];
      row.eachCell({ includeEmpty: false }, (cell) => values.push(String(cell.value ?? "")));
      rows.set(lrn, values.join(" | "));
    });

    const deceasedRow = rows.get(lrnByLabel.DECEASED);
    expect(deceasedRow, "deceased learner must be in the workbook").toBeTruthy();
    expect(deceasedRow).toContain("DRP");

    expect(rows.get(lrnByLabel.ENROLLED)).toBeTruthy();
    expect(rows.has(lrnByLabel.ORDINARY), "ordinary dropout must stay out").toBe(false);
    expect(rows.has(lrnByLabel.TRANSFERRED), "transferred learner must stay out").toBe(false);

    // Footer total reflects the two included learners (1 male + 1 female).
    expect(String(sheet.getCell("Q32").value)).toBe("2");
  });
});
