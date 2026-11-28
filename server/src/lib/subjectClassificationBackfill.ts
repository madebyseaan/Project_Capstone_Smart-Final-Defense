/**
 * subjectClassificationBackfill.ts — B5 current-year classification backfill.
 *
 * Fills only what legacy inference can prove for ONE school year:
 * - Subject.gradingProfileKey for active-year subjects that still have null.
 * - ClassAssignment.gradingProfileKey snapshots from the resolved subject key.
 *
 * Never touches historical years, grades, codes, names, or
 * declaredGradingProfileKey. Idempotent: rows already set are skipped.
 */

import {
  ClassificationSource,
  SubjectType,
  type PrismaClient,
} from "@prisma/client";

/** DO 015 / plan §6.1 inference for legacy `Subject.type` values. */
export const BACKFILL_PROFILE_BY_SUBJECT_TYPE: Record<SubjectType, string> = {
  CORE: "CORE_2026",
  MAPEH: "MAPEH_2026",
  TLE: "TLE_2026",
  MATH_SCIENCE: "CORE_2026",
};

export interface BackfillOptions {
  schoolYear: string;
  /** false = dry-run (plan only, no writes). */
  apply: boolean;
}

export interface BackfillSubjectPlan {
  id: string;
  code: string;
  name: string;
  type: SubjectType;
  targetProfileKey: string;
}

export interface BackfillAssignmentPlan {
  id: string;
  subjectCode: string;
  sectionName: string;
  targetProfileKey: string;
}

export interface BackfillPlan {
  schoolYear: string;
  subjects: BackfillSubjectPlan[];
  assignments: BackfillAssignmentPlan[];
  alreadyClassifiedSubjects: number;
  alreadySnapshottedAssignments: number;
  countsByType: Record<SubjectType, number>;
  requiredProfileKeys: string[];
}

export interface BackfillApplied {
  subjects: number;
  assignments: number;
}

export interface BackfillResult {
  plan: BackfillPlan;
  dryRun: boolean;
  applied: BackfillApplied;
}

export class BackfillMissingProfilesError extends Error {
  readonly schoolYear: string;
  readonly missingKeys: string[];

  constructor(schoolYear: string, missingKeys: string[]) {
    super(
      `Missing GradingProfile row(s) for SY ${schoolYear}: ${missingKeys.join(", ")}. ` +
        `No changes were written. Seed the profiles or choose another school year.`,
    );
    this.name = "BackfillMissingProfilesError";
    this.schoolYear = schoolYear;
    this.missingKeys = missingKeys;
  }
}

function emptyTypeCounts(): Record<SubjectType, number> {
  return {
    [SubjectType.CORE]: 0,
    [SubjectType.MAPEH]: 0,
    [SubjectType.TLE]: 0,
    [SubjectType.MATH_SCIENCE]: 0,
  };
}

/**
 * Build the deterministic backfill plan for one school year.
 * Throws before any write if a profile key that would be referenced is missing.
 */
export async function buildSubjectClassificationBackfillPlan(
  db: PrismaClient,
  schoolYear: string,
): Promise<BackfillPlan> {
  const assignments = await db.classAssignment.findMany({
    where: { schoolYear },
    select: {
      id: true,
      gradingProfileKey: true,
      subject: {
        select: {
          id: true,
          code: true,
          name: true,
          type: true,
          gradingProfileKey: true,
        },
      },
      section: { select: { name: true } },
    },
  });

  const profiles = await db.gradingProfile.findMany({
    where: { schoolYear },
    select: { key: true },
  });
  const profileKeys = new Set(profiles.map((row) => row.key));

  const subjectsById = new Map<
    string,
    {
      id: string;
      code: string;
      name: string;
      type: SubjectType;
      gradingProfileKey: string | null;
    }
  >();
  for (const assignment of assignments) {
    subjectsById.set(assignment.subject.id, assignment.subject);
  }

  const subjects: BackfillSubjectPlan[] = [];
  const plannedSubjectKeyById = new Map<string, string>();
  const countsByType = emptyTypeCounts();
  let alreadyClassifiedSubjects = 0;

  for (const subject of subjectsById.values()) {
    if (subject.gradingProfileKey !== null) {
      alreadyClassifiedSubjects += 1;
      continue;
    }

    const targetProfileKey = BACKFILL_PROFILE_BY_SUBJECT_TYPE[subject.type];
    if (!targetProfileKey) continue;

    subjects.push({
      id: subject.id,
      code: subject.code,
      name: subject.name,
      type: subject.type,
      targetProfileKey,
    });
    plannedSubjectKeyById.set(subject.id, targetProfileKey);
    countsByType[subject.type] += 1;
  }

  const assignmentPlans: BackfillAssignmentPlan[] = [];
  let alreadySnapshottedAssignments = 0;

  for (const assignment of assignments) {
    if (assignment.gradingProfileKey !== null) {
      alreadySnapshottedAssignments += 1;
      continue;
    }

    const targetProfileKey =
      assignment.subject.gradingProfileKey ?? plannedSubjectKeyById.get(assignment.subject.id);
    if (!targetProfileKey) continue;

    assignmentPlans.push({
      id: assignment.id,
      subjectCode: assignment.subject.code,
      sectionName: assignment.section.name,
      targetProfileKey,
    });
  }

  const requiredProfileKeys = Array.from(
    new Set([
      ...subjects.map((subject) => subject.targetProfileKey),
      ...assignmentPlans.map((assignment) => assignment.targetProfileKey),
    ]),
  ).sort();
  const missingKeys = requiredProfileKeys.filter((key) => !profileKeys.has(key));

  if (missingKeys.length > 0) {
    throw new BackfillMissingProfilesError(schoolYear, missingKeys);
  }

  subjects.sort((a, b) => a.code.localeCompare(b.code) || a.id.localeCompare(b.id));
  assignmentPlans.sort(
    (a, b) =>
      a.subjectCode.localeCompare(b.subjectCode) ||
      a.sectionName.localeCompare(b.sectionName) ||
      a.id.localeCompare(b.id),
  );

  return {
    schoolYear,
    subjects,
    assignments: assignmentPlans,
    alreadyClassifiedSubjects,
    alreadySnapshottedAssignments,
    countsByType,
    requiredProfileKeys,
  };
}

/** Apply a plan atomically. Null guards keep a concurrent run idempotent. */
export async function applySubjectClassificationBackfillPlan(
  db: PrismaClient,
  plan: BackfillPlan,
): Promise<BackfillApplied> {
  const subjectIdsByKey = new Map<string, string[]>();
  for (const subject of plan.subjects) {
    const ids = subjectIdsByKey.get(subject.targetProfileKey) ?? [];
    ids.push(subject.id);
    subjectIdsByKey.set(subject.targetProfileKey, ids);
  }

  const assignmentIdsByKey = new Map<string, string[]>();
  for (const assignment of plan.assignments) {
    const ids = assignmentIdsByKey.get(assignment.targetProfileKey) ?? [];
    ids.push(assignment.id);
    assignmentIdsByKey.set(assignment.targetProfileKey, ids);
  }

  return db.$transaction(async (tx) => {
    let subjects = 0;
    for (const [profileKey, ids] of subjectIdsByKey) {
      const result = await tx.subject.updateMany({
        where: { id: { in: ids }, gradingProfileKey: null },
        data: {
          gradingProfileKey: profileKey,
          classificationSource: ClassificationSource.INFERRED,
        },
      });
      subjects += result.count;
    }

    let assignments = 0;
    for (const [profileKey, ids] of assignmentIdsByKey) {
      const result = await tx.classAssignment.updateMany({
        where: { id: { in: ids }, gradingProfileKey: null },
        data: { gradingProfileKey: profileKey },
      });
      assignments += result.count;
    }

    return { subjects, assignments };
  });
}

export async function runSubjectClassificationBackfill(
  db: PrismaClient,
  options: BackfillOptions,
): Promise<BackfillResult> {
  const plan = await buildSubjectClassificationBackfillPlan(db, options.schoolYear);

  if (!options.apply) {
    return { plan, dryRun: true, applied: { subjects: 0, assignments: 0 } };
  }

  const applied = await applySubjectClassificationBackfillPlan(db, plan);
  return { plan, dryRun: false, applied };
}
