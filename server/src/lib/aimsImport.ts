/**
 * aimsImport.ts — Import AIMS scores into the grade ledger.
 *
 * Extracted from grades-sub/aims.ts so the core logic is testable.
 * The ROUTE keeps all guards (ownership, isActive, HG, locks, current-term).
 * This lib receives pre-validated input and does the data work.
 */

import { Term, AuditAction, AuditSeverity, Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { logger } from "./logger";
import { createAuditLog } from "./audit";
import { getGradingModeForSchoolYear } from "./gradingMode";
import { calculateGrades, createGradeSnapshot, resolveEffectiveWeightsForClassAssignment } from "../routes/grades-sub/helpers";
import { MAX_PT_COLUMNS, MAX_WW_COLUMNS } from "./assessmentColumns";
import { ledgerAimsAssessmentIds, ledgerItemHoldsScore } from "./aimsLedgerState";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ImportResult {
  savedCount: number;
  skipped: {
    finalized: number;
    notFound: number;
    alreadyImported: number;
    archived: number;
  };
  importedAssessments: string[];
  qaSkippedOccupied: number;
  /** Assessments that could not be placed because WW/PT hit the DepEd column cap. */
  overCapacity: {
    assessmentIds: string[];
    ww: number;
    pt: number;
  };
  /** Present when nothing could be imported because AIMS has no staged rows yet. */
  reason?: "no_staging_rows";
}

export interface ImportInput {
  classAssignmentId: string;
  term: Term;
  assessmentIds?: string[];
  teacherId: string;
  teacherUserId: string;
}

// ---------------------------------------------------------------------------
// Helpers for smart column allocation
// ---------------------------------------------------------------------------

const DEFAULT_NAME_RE = /^((WW|PT)\s*\d+)$/i;

/**
 * Pad a score array to the class-wide column width. Column edits are
 * positional, so a row shorter than the class width would otherwise lose a
 * different assessment when the last column is removed.
 */
function padColumnWidth(
  items: any[],
  width: number,
  category: 'WW' | 'PT',
  columnMax?: Map<number, number>,
): any[] {
  if (items.length >= width) return items;
  const out = [...items];
  while (out.length < width) {
    const idx = out.length;
    out.push({ name: `${category} ${idx + 1}`, score: 0, maxScore: columnMax?.get(idx) ?? 10 });
  }
  return out;
}

/**
 * A padded/placeholder cell sitting in a column that now carries an AIMS
 * assessment must use that assessment's HPS (not the 10-point default), or the
 * learner's PS is computed against the wrong denominator.
 */
function alignPlaceholderMax(
  items: any[],
  columnMax: Map<number, number>,
): { items: any[]; changed: boolean } {
  let out = items;
  let changed = false;
  for (const [slot, max] of columnMax) {
    const item = out[slot];
    if (!item || item.isAims) continue;
    if (Number(item.score ?? 0) !== 0) continue;
    if (Number(item.maxScore ?? 0) === max) continue;
    if (!changed) {
      out = [...out];
      changed = true;
    }
    out[slot] = { ...item, maxScore: max };
  }
  return { items: out, changed };
}



const EMPTY_LEDGER_IDS: ReadonlySet<string> = new Set<string>();

const isFreeItem = (it: any): boolean =>
  !it || (
    (!it.name || DEFAULT_NAME_RE.test(it.name.trim())) &&
    (!it.description || DEFAULT_NAME_RE.test(it.description.trim())) &&
    !it.date &&
    (it.score ?? 0) === 0 &&
    (it.maxScore ?? 10) <= 10 &&
    !it.isAims
  );

// ---------------------------------------------------------------------------
// Core import logic
// ---------------------------------------------------------------------------

/**
 * Import AIMS scores into the grade ledger for a class assignment.
 *
 * Preconditions (enforced by the route, NOT by this function):
 *   - Caller owns the class assignment
 *   - Assignment is active (not archived)
 *   - Subject is not Homeroom Guidance
 *   - Grade edit locks pass (archived -> year -> term; approved edit request bypasses term)
 *   - Current-term or approved edit request for past/future terms
 *
 * Phase 7 changes:
 *   - Includes QA in query (QA imports only when teacher slot is empty)
 *   - Tags imported items with isAims: true + assessmentId
 *   - Smart column allocation: occupies free placeholder slots, never overwrites teacher data
 *   - Selective importedAt stamping: only marks rows actually written
 */
export async function importAimsScoresToGrades(input: ImportInput): Promise<ImportResult> {
  const { classAssignmentId, term, assessmentIds, teacherId, teacherUserId } = input;

  // Fetch class assignment with relations for snapshot/audit
  const classAssignment = await prisma.classAssignment.findUnique({
    where: { id: classAssignmentId },
    include: { subject: true, section: true },
  });
  if (!classAssignment) {
    return { savedCount: 0, skipped: { finalized: 0, notFound: 0, alreadyImported: 0, archived: 0 }, importedAssessments: [], qaSkippedOccupied: 0, overCapacity: { assessmentIds: [], ww: 0, pt: 0 } };
  }

  // Phase 7: Include QA in the query (QA imports only when teacher slot is empty)
  const aimsWhere: any = { classAssignmentId, term, category: { in: ['WW', 'PT', 'QA'] } };
  if (assessmentIds && assessmentIds.length > 0) aimsWhere.assessmentId = { in: assessmentIds };
  const aimsScores = await prisma.aimsScore.findMany({
    where: aimsWhere,
    include: { student: { select: { id: true } } },
  });

  if (aimsScores.length === 0) {
    return {
      savedCount: 0,
      skipped: { finalized: 0, notFound: 0, alreadyImported: 0, archived: 0 },
      importedAssessments: [],
      qaSkippedOccupied: 0,
      overCapacity: { assessmentIds: [], ww: 0, pt: 0 },
      reason: "no_staging_rows",
    };
  }

  // Group by student
  const scoresByStudent = new Map<string, typeof aimsScores>();
  for (const s of aimsScores) {
    if (!scoresByStudent.has(s.studentId)) scoresByStudent.set(s.studentId, []);
    scoresByStudent.get(s.studentId)!.push(s);
  }

  // Last imported points per assessment — lets a genuine AIMS 0 stay "imported"
  // while a cleared cell (0 with a different baseline) stays re-importable.
  const expectedPointsByAssessment = new Map<string, number | null>();
  for (const s of aimsScores) {
    if (!expectedPointsByAssessment.has(s.assessmentId) || expectedPointsByAssessment.get(s.assessmentId) === null) {
      expectedPointsByAssessment.set(s.assessmentId, s.importedPointsEarned);
    }
  }

  // Resolve effective weights and grading mode for grade computation
  const effectiveWeights = await resolveEffectiveWeightsForClassAssignment(classAssignmentId);
  const gradingMode = await getGradingModeForSchoolYear(classAssignment.schoolYear);

  let savedCount = 0;
  let finalizedSkipped = 0;
  let notFoundSkipped = 0;
  let archivedSkipped = 0;
  let qaSkippedOccupied = 0;
  const alreadyImportedAssessments = new Set<string>();
  const importedAssessmentIds = new Set<string>();

  // Check enrollments for DROPPED/TRANSFERRED status
  const studentIds = Array.from(scoresByStudent.keys());
  const enrollments = await prisma.enrollment.findMany({
    where: {
      studentId: { in: studentIds },
      sectionId: classAssignment.sectionId,
      schoolYear: classAssignment.schoolYear,
    },
  });
  const enrollmentMap = new Map(enrollments.map(e => [e.studentId, e]));

  // Fetch user for audit logging
  const user = await prisma.user.findUnique({ where: { id: teacherUserId } });

  // Phase 7A: Compute global per-category allocation map BEFORE the per-student loop.
  const allGrades = await prisma.grade.findMany({
    where: { classAssignmentId, term },
    select: {
      studentId: true,
      writtenWorkScores: true,
      perfTaskScores: true,
      quarterlyAssessScore: true,
      qaSource: true,
      qaAssessmentId: true,
    },
  });

  // Fetch predecessor grades for allocation (students without own grades)
  const allStudentIds = Array.from(scoresByStudent.keys());
  const ownStudentIds = new Set(allGrades.map(g => g.studentId));
  const needsPredIds = allStudentIds.filter(sid => !ownStudentIds.has(sid));
  const predGradesForAlloc: typeof allGrades = [];
  if (needsPredIds.length > 0) {
    const predAssignments = await prisma.classAssignment.findMany({
      where: {
        subjectId: classAssignment.subjectId,
        sectionId: classAssignment.sectionId,
        schoolYear: classAssignment.schoolYear,
        isActive: false,
        id: { not: classAssignmentId },
        grades: { some: {} },
      },
      select: { id: true, archivedAt: true },
      orderBy: { archivedAt: 'desc' },
    });
    if (predAssignments.length > 0) {
      const predIds = predAssignments.map(p => p.id);
      const rawPredGrades = await prisma.grade.findMany({
        where: { classAssignmentId: { in: predIds }, studentId: { in: needsPredIds }, term },
        select: {
          studentId: true,
          writtenWorkScores: true,
          perfTaskScores: true,
          quarterlyAssessScore: true,
          qaSource: true,
          qaAssessmentId: true,
        },
        orderBy: { classAssignment: { archivedAt: 'desc' } },
      });
      const seen = new Set<string>();
      for (const pg of rawPredGrades) {
        if (!seen.has(pg.studentId)) { seen.add(pg.studentId); predGradesForAlloc.push(pg); }
      }
    }
  }

  // Build per-student seed map for import (full predecessor rows)
  const predSeedMap = new Map<string, any>();
  if (needsPredIds.length > 0) {
    const predAssignments2 = await prisma.classAssignment.findMany({
      where: {
        subjectId: classAssignment.subjectId,
        sectionId: classAssignment.sectionId,
        schoolYear: classAssignment.schoolYear,
        isActive: false,
        id: { not: classAssignmentId },
        grades: { some: {} },
      },
      select: { id: true, archivedAt: true },
      orderBy: { archivedAt: 'desc' },
    });
    if (predAssignments2.length > 0) {
      const predIds2 = predAssignments2.map(p => p.id);
      const rawSeeds = await prisma.grade.findMany({
        where: { classAssignmentId: { in: predIds2 }, studentId: { in: needsPredIds }, term },
        orderBy: { classAssignment: { archivedAt: 'desc' } },
      });
      for (const sg of rawSeeds) {
        if (!predSeedMap.has(sg.studentId)) predSeedMap.set(sg.studentId, sg);
      }
    }
  }

  const allGradesMerged = [...allGrades, ...predGradesForAlloc];

  // Ledger presence is authoritative — `importedAt` is provenance only.
  // Checking the seed as well keeps a copied predecessor ledger row from being
  // re-imported (it is written back by the upsert below).
  const ledgerIdsByStudent = new Map<string, Set<string>>();
  for (const g of allGrades) {
    ledgerIdsByStudent.set(g.studentId, ledgerAimsAssessmentIds(g, expectedPointsByAssessment));
  }
  for (const [sid, g] of predSeedMap) {
    if (!ledgerIdsByStudent.has(sid)) {
      ledgerIdsByStudent.set(sid, ledgerAimsAssessmentIds(g, expectedPointsByAssessment));
    }
  }
  const ledgerIdsFor = (studentId: string): ReadonlySet<string> =>
    ledgerIdsByStudent.get(studentId) ?? EMPTY_LEDGER_IDS;

  const freeIndices = (key: 'writtenWorkScores' | 'perfTaskScores'): number[] => {
    const arrs = allGradesMerged.map(g => (g[key] as any[]) ?? []);
    if (arrs.length === 0) return [];
    const maxLen = Math.max(...arrs.map(a => a.length));
    const free: number[] = [];
    for (let i = 0; i < maxLen; i++) if (arrs.every(a => isFreeItem(a[i]))) free.push(i);
    return free;
  };

  const maxLenOf = (key: 'writtenWorkScores' | 'perfTaskScores'): number =>
    Math.max(0, ...allGradesMerged.map(g => ((g[key] as any[]) ?? []).length));

  /**
   * Assessments still needed by at least one learner, earliest graded first.
   * Derived from the ledger, never from `importedAt` — otherwise a partially
   * imported assessment is dropped for the whole class.
   */
  const catAssessments = (cat: 'WW' | 'PT'): string[] => {
    const earliest = new Map<string, string>();
    for (const s of aimsScores) {
      if (s.category !== cat) continue;
      if (ledgerIdsFor(s.studentId).has(s.assessmentId)) continue;
      const at = s.gradedAt?.toISOString() ?? '';
      const prev = earliest.get(s.assessmentId);
      if (prev === undefined || at < prev) earliest.set(s.assessmentId, at);
    }
    return Array.from(earliest.entries())
      .sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]))
      .map(([id]) => id);
  };

  /**
   * A cleared AIMS cell keeps its slot (`isAims + assessmentId`, score 0), so a
   * re-import must land back in the same column instead of appending a
   * duplicate that shows the same assessment twice.
   */
  const existingAimsSlots = new Map<string, number>();
  for (const column of ['writtenWorkScores', 'perfTaskScores'] as const) {
    for (const g of allGradesMerged) {
      const arr = (g[column] as any[]) ?? [];
      arr.forEach((item, idx) => {
        if (item?.isAims !== true) return;
        if (typeof item?.assessmentId !== 'string' || !item.assessmentId) return;
        if (!existingAimsSlots.has(item.assessmentId)) existingAimsSlots.set(item.assessmentId, idx);
      });
    }
  }

  const allocateIndices = (cat: 'WW' | 'PT'): { alloc: Map<string, number>; over: string[] } => {
    const key = cat === 'WW' ? 'writtenWorkScores' : 'perfTaskScores';
    const cap = cat === 'WW' ? MAX_WW_COLUMNS : MAX_PT_COLUMNS;
    // Only slots inside the DepEd cap count as free — a legacy row longer
    // than the cap must not pull new scores into an invisible column.
    const free = freeIndices(key).filter((i) => i < cap);
    const assessments = catAssessments(cat);
    const alloc = new Map<string, number>();
    const usedSlots = new Set<number>();
    const over: string[] = [];
    let freeIdx = 0;
    let overflow = Math.min(maxLenOf(key), cap);
    for (const id of assessments) {
      const existingSlot = existingAimsSlots.get(id);
      if (existingSlot !== undefined && existingSlot < cap && !usedSlots.has(existingSlot)) {
        alloc.set(id, existingSlot);
        usedSlots.add(existingSlot);
        continue;
      }
      if (freeIdx < free.length) {
        const slot = free[freeIdx++];
        alloc.set(id, slot);
        usedSlots.add(slot);
      } else if (overflow < cap && !usedSlots.has(overflow)) {
        alloc.set(id, overflow);
        usedSlots.add(overflow++);
      } else {
        over.push(id);
      }
    }
    return { alloc, over };
  };

  const wwPlan = allocateIndices('WW');
  const ptPlan = allocateIndices('PT');
  const wwAllocation = wwPlan.alloc;
  const ptAllocation = ptPlan.alloc;
  const overCapacity = {
    assessmentIds: [...wwPlan.over, ...ptPlan.over],
    ww: wwPlan.over.length,
    pt: ptPlan.over.length,
  };

  // Column maxima for the slots being filled — paddings must not invent a
  // 10-point HPS for an assessment whose max is 100.
  const wwColumnMax = new Map<number, number>();
  const ptColumnMax = new Map<number, number>();
  for (const s of aimsScores) {
    const slot = s.category === 'WW' ? wwAllocation.get(s.assessmentId) : s.category === 'PT' ? ptAllocation.get(s.assessmentId) : undefined;
    if (slot === undefined) continue;
    const target = s.category === 'WW' ? wwColumnMax : ptColumnMax;
    if (!target.has(slot)) target.set(slot, s.maxPoints);
  }
  const allocatedWidth = (alloc: Map<string, number>): number =>
    alloc.size === 0 ? 0 : Math.max(...Array.from(alloc.values()).map(i => i + 1));
  const wwWidth = Math.min(MAX_WW_COLUMNS, Math.max(maxLenOf('writtenWorkScores'), allocatedWidth(wwAllocation)));
  const ptWidth = Math.min(MAX_PT_COLUMNS, Math.max(maxLenOf('perfTaskScores'), allocatedWidth(ptAllocation)));

  // Transaction: per-student import
  await prisma.$transaction(async (tx) => {
    for (const [studentId, studentScores] of scoresByStudent) {
      // Skip DROPPED/TRANSFERRED
      const enrollment = enrollmentMap.get(studentId);
      if (enrollment && (enrollment.status === "DROPPED" || enrollment.status === "TRANSFERRED")) {
        notFoundSkipped++;
        continue;
      }

      const existingGrade = await tx.grade.findUnique({
        where: { studentId_classAssignmentId_term: { studentId, classAssignmentId, term } },
      });

      const seedGrade = existingGrade ?? predSeedMap.get(studentId) ?? null;

      // Skip FINALIZED
      if (existingGrade?.status === "FINALIZED") {
        finalizedSkipped++;
        continue;
      }

      // Skip archived (P0-3: per-student check for post-rollover mixed classes)
      if (existingGrade?.isArchived) {
        archivedSkipped++;
        continue;
      }

      // Filter to scores the ledger does NOT already hold. The ledger is the
      // source of truth: a removed column / cleared cell / deleted grade row
      // makes the assessment importable again.
      const ledgerIds = ledgerIdsFor(studentId);
      const nonImported = studentScores.filter(s => !ledgerIds.has(s.assessmentId));
      if (nonImported.length === 0) {
        for (const s of studentScores) alreadyImportedAssessments.add(s.assessmentId);
        continue;
      }

      // Defensive dedupe: skip assessments already in the grade array with isAims.
      // Cleared cells (score 0 / A / E) do not count — they are re-filled below.
      const existingWW = (seedGrade?.writtenWorkScores as any[] ?? []);
      const existingPT = (seedGrade?.perfTaskScores as any[] ?? []);
      const existingAimsIds = new Set<string>();
      for (const it of [...existingWW, ...existingPT]) {
        if (it?.isAims && it?.assessmentId && ledgerItemHoldsScore(it, expectedPointsByAssessment)) {
          existingAimsIds.add(it.assessmentId);
        }
      }

      // Split into WW, PT, QA
      const wwScores = nonImported.filter(s => s.category === "WW" && !existingAimsIds.has(s.assessmentId));
      const ptScores = nonImported.filter(s => s.category === "PT" && !existingAimsIds.has(s.assessmentId));
      const qaScores = nonImported.filter(s => s.category === "QA");

      // Smart column allocation — place items at allocated indices
      const place = (arr: any[], idx: number, item: any | null, cat: 'WW' | 'PT'): any[] => {
        const out = [...arr];
        while (out.length < idx) out.push({ name: `${cat} ${out.length + 1}`, score: 0, maxScore: 0 });
        if (out.length === idx) out.push(item ?? { name: `${cat} ${idx + 1}`, score: 0, maxScore: 0 });
        else if (item) out[idx] = item;
        return out;
      };

      // Place WW items
      let mergedWW = [...existingWW];
      for (const s of wwScores) {
        const targetIdx = wwAllocation.get(s.assessmentId);
        if (targetIdx !== undefined) {
          mergedWW = place(mergedWW, targetIdx, {
            name: s.assessmentTitle,
            score: s.pointsEarned,
            maxScore: s.maxPoints,
            date: s.gradedAt?.toISOString().slice(0, 10) ?? null,
            isAims: true,
            assessmentId: s.assessmentId,
          }, 'WW');
        }
      }

      // Place PT items
      let mergedPT = [...existingPT];
      for (const s of ptScores) {
        const targetIdx = ptAllocation.get(s.assessmentId);
        if (targetIdx !== undefined) {
          mergedPT = place(mergedPT, targetIdx, {
            name: s.assessmentTitle,
            score: s.pointsEarned,
            maxScore: s.maxPoints,
            date: s.gradedAt?.toISOString().slice(0, 10) ?? null,
            isAims: true,
            assessmentId: s.assessmentId,
          }, 'PT');
        }
      }

      // QA import — skip-if-occupied
      let finalQAScore = seedGrade?.quarterlyAssessScore ?? 0;
      let finalQAMax = seedGrade?.quarterlyAssessMax ?? 100;
      let finalQADesc = seedGrade?.qaDescription ?? null;
      let finalQADate = seedGrade?.qaDate ?? null;
      let qaApplied = false;
      let qaAppliedAssessmentId: string | null = null;
      const rowsToMark: typeof aimsScores = [];

      if (qaScores.length > 0) {
        const occupied = (seedGrade?.quarterlyAssessScore ?? 0) > 0;
        if (occupied) {
          qaSkippedOccupied++;
        } else {
          const latest = qaScores.reduce((l, s) => ((s.gradedAt ?? '') >= (l?.gradedAt ?? '') ? s : l), qaScores[0]);
          finalQAScore = latest.pointsEarned;
          finalQAMax = latest.maxPoints;
          finalQADesc = latest.assessmentTitle;
          finalQADate = latest.gradedAt?.toISOString().slice(0, 10) ?? null;
          qaApplied = true;
          qaAppliedAssessmentId = latest.assessmentId;
          rowsToMark.push(latest);
          importedAssessmentIds.add(latest.assessmentId);
        }
      }

      // Collect rows to mark for WW/PT
      for (const s of wwScores) {
        if (wwAllocation.has(s.assessmentId)) rowsToMark.push(s);
      }
      for (const s of ptScores) {
        if (ptAllocation.has(s.assessmentId)) rowsToMark.push(s);
      }

      // Recompute grades (never trust AIMS-computed grades)
      const calculated = await calculateGrades(
        mergedWW, mergedPT,
        finalQAScore, finalQAMax,
        effectiveWeights.ww, effectiveWeights.pt, effectiveWeights.qa,
        gradingMode,
      );

      const gradePayload = {
        writtenWorkScores: mergedWW,
        perfTaskScores: mergedPT,
        // An imported AIMS QA is a composite — it supersedes any ST1/ST2/TE breakdown.
        // On update, leave a teacher's existing exam breakdown untouched; on create,
        // inherit the predecessor's exam breakdown (seedGrade) so it is not lost.
        examScores: qaApplied ? Prisma.DbNull : (existingGrade ? undefined : (seedGrade?.examScores ?? undefined)),
        quarterlyAssessScore: finalQAScore,
        quarterlyAssessMax: finalQAMax,
        qaDescription: finalQADesc,
        qaDate: finalQADate,
        qaSource: qaApplied ? "AIMS" : undefined,
        qaAssessmentId: qaApplied ? qaAppliedAssessmentId : undefined,
        writtenWorkPS: calculated.writtenWorkPS,
        perfTaskPS: calculated.perfTaskPS,
        quarterlyAssessPS: calculated.quarterlyAssessPS,
        initialGrade: calculated.initialGrade,
        quarterlyGrade: calculated.quarterlyGrade,
        qualitativeDescriptor: null,
        lastEditedByUserId: teacherUserId,
      };

      const grade = await tx.grade.upsert({
        where: { studentId_classAssignmentId_term: { studentId, classAssignmentId, term } },
        update: gradePayload,
        create: { studentId, classAssignmentId, term, ...gradePayload },
      });

      // Selective importedAt + provenance stamping — only mark rows actually written
      if (rowsToMark.length > 0) {
        const stampedAt = new Date();
        for (const row of rowsToMark) {
          await tx.aimsScore.update({
            where: { id: row.id },
            data: {
              importedAt: stampedAt,
              importedPointsEarned: row.pointsEarned,
              importedMaxPoints: row.maxPoints,
              importedAttemptNumber: row.attemptNumber,
              importedTerm: row.term,
            },
          });
        }
      }

      for (const s of [...wwScores, ...ptScores]) {
        if (wwAllocation.has(s.assessmentId) || ptAllocation.has(s.assessmentId)) {
          importedAssessmentIds.add(s.assessmentId);
        }
      }

      // Snapshot + audit
      const student = await tx.student.findUnique({ where: { id: studentId }, select: { firstName: true, lastName: true } });
      if (user) {
        await createGradeSnapshot({
          gradeId: grade.id, studentId: grade.studentId, classAssignmentId: grade.classAssignmentId,
          teacherId, subjectCode: classAssignment.subject.code, subjectName: classAssignment.subject.name,
          sectionId: classAssignment.sectionId, sectionName: classAssignment.section.name,
          schoolYear: classAssignment.schoolYear, term: grade.term,
          snapshot: {
            writtenWorkScores: grade.writtenWorkScores, perfTaskScores: grade.perfTaskScores,
            quarterlyAssessScore: grade.quarterlyAssessScore, quarterlyAssessMax: grade.quarterlyAssessMax,
            qaDescription: grade.qaDescription, qaDate: grade.qaDate,
            writtenWorkPS: grade.writtenWorkPS, perfTaskPS: grade.perfTaskPS,
            quarterlyAssessPS: grade.quarterlyAssessPS, initialGrade: grade.initialGrade,
            quarterlyGrade: grade.quarterlyGrade, qualitativeDescriptor: grade.qualitativeDescriptor,
          },
        });
        await createAuditLog(
          existingGrade ? AuditAction.UPDATE : AuditAction.CREATE,
          { id: user.id, firstName: user.firstName, lastName: user.lastName, role: user.role },
          `AIMS Import: ${student?.firstName || ""} ${student?.lastName || ""} — ${classAssignment.subject.name} (${term})`,
          "Grades", `Imported ${rowsToMark.length} AIMS score(s)${qaApplied ? ' (incl. QA)' : ''}`,
          undefined, AuditSeverity.INFO, grade.id,
        );
      }
      savedCount++;
    }

    // Normalise column widths for every editable learner so a later
    // "remove last column" hits the same assessment for the whole class.
    const paddable = await tx.grade.findMany({
      where: { classAssignmentId, term, status: { not: "FINALIZED" }, isArchived: false },
      select: { id: true, writtenWorkScores: true, perfTaskScores: true },
    });
    for (const g of paddable) {
      const ww = (g.writtenWorkScores as any[]) ?? [];
      const pt = (g.perfTaskScores as any[]) ?? [];
      const alignedWW = alignPlaceholderMax(padColumnWidth(ww, wwWidth, "WW", wwColumnMax), wwColumnMax);
      const alignedPT = alignPlaceholderMax(padColumnWidth(pt, ptWidth, "PT", ptColumnMax), ptColumnMax);
      if (
        !alignedWW.changed &&
        !alignedPT.changed &&
        alignedWW.items.length === ww.length &&
        alignedPT.items.length === pt.length
      ) {
        continue;
      }
      await tx.grade.update({
        where: { id: g.id },
        data: { writtenWorkScores: alignedWW.items, perfTaskScores: alignedPT.items },
      });
    }
  });

  // Term move: an assessment AIMS re-binned must not linger in another term's
  // ledger (F7 — it would be imported twice, once per term).
  if (importedAssessmentIds.size > 0) {
    try {
      await pruneAimsItemsFromOtherTerms({
        classAssignmentId,
        term,
        assessmentIds: importedAssessmentIds,
        schoolYear: classAssignment.schoolYear,
      });
    } catch (err: any) {
      logger.warn(`[AIMS Import] Term-move cleanup failed for ${classAssignmentId}: ${err.message}`);
    }
  }

  return {
    savedCount,
    skipped: {
      finalized: finalizedSkipped,
      notFound: notFoundSkipped,
      alreadyImported: alreadyImportedAssessments.size,
      archived: archivedSkipped,
    },
    importedAssessments: Array.from(importedAssessmentIds),
    qaSkippedOccupied,
    overCapacity: overCapacity.assessmentIds.length > 0 || overCapacity.ww > 0 || overCapacity.pt > 0
      ? overCapacity
      : { assessmentIds: [], ww: 0, pt: 0 },
  };
}

/**
 * Remove ledger items for assessments that AIMS has since moved to another
 * term, then recompute that term's stored grade inputs.
 */
async function pruneAimsItemsFromOtherTerms(args: {
  classAssignmentId: string;
  term: Term;
  assessmentIds: Set<string>;
  schoolYear: string;
}): Promise<number> {
  const { classAssignmentId, term, assessmentIds, schoolYear } = args;
  const grades = await prisma.grade.findMany({
    where: { classAssignmentId, term: { not: term } },
    select: {
      id: true,
      writtenWorkScores: true,
      perfTaskScores: true,
      quarterlyAssessScore: true,
      quarterlyAssessMax: true,
    },
  });
  if (grades.length === 0) return 0;

  const effectiveWeights = await resolveEffectiveWeightsForClassAssignment(classAssignmentId);
  const gradingMode = await getGradingModeForSchoolYear(schoolYear);
  let changed = 0;

  for (const grade of grades) {
    const ww = Array.isArray(grade.writtenWorkScores) ? (grade.writtenWorkScores as any[]) : [];
    const pt = Array.isArray(grade.perfTaskScores) ? (grade.perfTaskScores as any[]) : [];
    const strip = (items: any[]) =>
      items.filter(
        (item) =>
          !(
            item?.isAims === true &&
            typeof item?.assessmentId === "string" &&
            assessmentIds.has(item.assessmentId)
          ),
      );

    const nextWW = strip(ww);
    const nextPT = strip(pt);
    if (nextWW.length === ww.length && nextPT.length === pt.length) continue;

    const calculated = await calculateGrades(
      nextWW,
      nextPT,
      grade.quarterlyAssessScore ?? 0,
      grade.quarterlyAssessMax || 100,
      effectiveWeights.ww,
      effectiveWeights.pt,
      effectiveWeights.qa,
      gradingMode,
    );

    await prisma.grade.update({
      where: { id: grade.id },
      data: {
        writtenWorkScores: nextWW,
        perfTaskScores: nextPT,
        writtenWorkPS: calculated.writtenWorkPS,
        perfTaskPS: calculated.perfTaskPS,
        quarterlyAssessPS: calculated.quarterlyAssessPS,
        initialGrade: calculated.initialGrade,
        quarterlyGrade: calculated.quarterlyGrade,
        qualitativeDescriptor: null,
      },
    });
    changed++;
  }

  return changed;
}
