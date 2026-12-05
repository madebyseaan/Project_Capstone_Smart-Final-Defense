/**
 * aimsLinkMigration.ts — keep the AIMS course link with the class, not the teacher.
 *
 * AIMS owns the course per (section, subject); a permanent reassignment updates
 * the AIMS teacher in place. SMART stores `aimsCourseId` on a ClassAssignment,
 * so when ATLAS reassigns a class the archived row must hand its link to the
 * active successor. Leaving it on the archived row silently stops score import
 * for the new teacher.
 *
 * Idempotent: an archived row with no link, or a successor that already has one,
 * is left alone. A successor linked to a *different* course is a conflict: both
 * rows keep their links and the conflict is logged, never dropped.
 */

import { prisma } from './prisma';
import { logger } from './logger';

export async function migrateAimsCourseLinksForReassignedClasses(
  schoolYear: string,
): Promise<number> {
  const archived = await prisma.classAssignment.findMany({
    where: { schoolYear, isActive: false, aimsCourseId: { not: null } },
    select: { id: true, subjectId: true, sectionId: true, aimsCourseId: true },
  });

  if (archived.length === 0) return 0;

  let moved = 0;
  for (const old of archived) {
    const successor = await prisma.classAssignment.findFirst({
      where: {
        schoolYear,
        subjectId: old.subjectId,
        sectionId: old.sectionId,
        isActive: true,
        id: { not: old.id },
      },
      select: { id: true, aimsCourseId: true },
    });
    if (!successor) continue;

    if (successor.aimsCourseId === old.aimsCourseId) {
      // Already handed over (e.g. by recordDeparture, or a previous run that
      // only cleared the archived row). Drop the duplicate pointer.
      await prisma.classAssignment.update({
        where: { id: old.id },
        data: { aimsCourseId: null },
      });
      moved++;
      continue;
    }

    if (successor.aimsCourseId) {
      logger.warn(
        `[AimsLinkMigration] Conflict for ${old.sectionId}/${old.subjectId} ${schoolYear}: ` +
          `archived assignment ${old.id} has ${old.aimsCourseId}, active successor ` +
          `${successor.id} has ${successor.aimsCourseId}. Both links kept; manual review required.`,
      );
      continue;
    }

    await prisma.$transaction([
      prisma.classAssignment.update({
        where: { id: old.id },
        data: { aimsCourseId: null },
      }),
      prisma.classAssignment.update({
        where: { id: successor.id },
        data: { aimsCourseId: old.aimsCourseId },
      }),
    ]);
    moved++;
  }

  if (moved > 0) {
    logger.info(
      `[AimsLinkMigration] Moved ${moved} AIMS course link(s) to successor assignments for ${schoolYear}`,
    );
  }
  return moved;
}
