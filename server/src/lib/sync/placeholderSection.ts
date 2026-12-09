/**
 * placeholderSection.ts — hidden storage for terminal learners EnrollPro never
 * sectioned (2026-12-08 Not-Returning contract).
 *
 * EnrollPro can publish a learner as TRANSFERRED_OUT/DROPPED before a section
 * exists. SMART still needs a real Enrollment row so the learner is visible in
 * Former Students, but it must never invent a Section with a blank name.
 *
 * Storage: one hidden placeholder per school year + grade level, named
 * `UNASSIGNED`, flagged `isPlaceholder`, with no adviser and no class
 * assignments. Every picker/list filters `isPlaceholder: false`; prune and the
 * sync's orphan cleanup must never delete it (a cascade would take the
 * enrollment with it).
 */

import type { GradeLevel } from "@prisma/client";
import { prisma } from "../prisma";

export const PLACEHOLDER_SECTION_NAME = "UNASSIGNED";

/**
 * Upsert the placeholder section for a school year + grade level and return its
 * id. Idempotent: the `name_gradeLevel_schoolYear` key makes repeated syncs
 * reuse the same row.
 */
export async function getPlaceholderSection(
  schoolYear: string,
  gradeLevel: GradeLevel,
): Promise<string> {
  const section = await prisma.section.upsert({
    where: {
      name_gradeLevel_schoolYear: {
        name: PLACEHOLDER_SECTION_NAME,
        gradeLevel,
        schoolYear,
      },
    },
    // Force the storage flags: a placeholder never has an adviser and is never
    // linked to an EnrollPro section.
    update: {
      isPlaceholder: true,
      adviserId: null,
      enrollproSectionId: null,
    },
    create: {
      name: PLACEHOLDER_SECTION_NAME,
      gradeLevel,
      schoolYear,
      isPlaceholder: true,
      adviserId: null,
      enrollproSectionId: null,
    },
    select: { id: true },
  });

  return section.id;
}
