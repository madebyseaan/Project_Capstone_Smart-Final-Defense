/**
 * atlasClassAssignmentSync.ts — ATLAS ownership upsert with the profile snapshot.
 *
 * New assignments snapshot the subject's effective `gradingProfileKey`.
 * Existing assignments are reactivated/updated WITHOUT touching their snapshot,
 * so a later reclassification cannot rewrite a historical class record.
 * Retired subjects are never assigned.
 *
 * A departed teacher's assignment is never reactivated by the feed: a departure
 * is an explicit event and only the admin/scheduler may undo it.
 */

import type { PrismaClient } from "@prisma/client";

export interface EnsureAtlasClassAssignmentInput {
  teacherId: string;
  subjectId: string;
  sectionId: string;
  schoolYear: string;
  subjectRetiredAt: Date | null;
  gradingProfileKey: string | null;
  /** Teacher ids with an already-applied departure (computed once per sync). */
  departedTeacherIds?: Set<string>;
}

export type EnsureAtlasClassAssignmentResult = "upserted" | "skipped-retired" | "skipped-departed";

export async function ensureAtlasClassAssignment(
  db: PrismaClient,
  input: EnsureAtlasClassAssignmentInput,
): Promise<EnsureAtlasClassAssignmentResult> {
  if (input.subjectRetiredAt) return "skipped-retired";
  if (input.departedTeacherIds?.has(input.teacherId)) return "skipped-departed";

  await db.classAssignment.upsert({
    where: {
      teacherId_subjectId_sectionId_schoolYear: {
        teacherId: input.teacherId,
        subjectId: input.subjectId,
        sectionId: input.sectionId,
        schoolYear: input.schoolYear,
      },
    },
    update: {
      teachingMinutes: null,
      isActive: true,
      archivedAt: null,
      archivedReason: null,
      successorTeacherId: null,
    },
    create: {
      teacherId: input.teacherId,
      subjectId: input.subjectId,
      sectionId: input.sectionId,
      schoolYear: input.schoolYear,
      teachingMinutes: null,
      isActive: true,
      gradingProfileKey: input.gradingProfileKey,
    },
  });

  return "upserted";
}
