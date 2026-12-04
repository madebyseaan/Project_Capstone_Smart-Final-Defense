import { prisma } from './prisma';
import { Prisma, WorkloadType } from '@prisma/client';

const DEFAULT_ADVISORY_EQUIVALENT_MINUTES = 60;

export function getAdvisoryEquivalentMinutes(): number {
  const raw = process.env.ADVISORY_EQUIVALENT_MINUTES ?? String(DEFAULT_ADVISORY_EQUIVALENT_MINUTES);
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_ADVISORY_EQUIVALENT_MINUTES;
}

/**
 * Keep exactly one ADVISORY_ROLE row per section + school year.
 *
 * The adviser is a single-valued fact on Section. A hand-over or a departure
 * must therefore replace the previous row, not add a second one. Passing a null
 * teacher clears the row (the section has no adviser).
 *
 * `tx` lets the departure transaction move the row atomically with the advisory.
 */
export async function syncAdvisoryWorkloadEntry(params: {
  teacherId: string | null | undefined;
  sectionId: string;
  schoolYear: string;
  tx?: Prisma.TransactionClient;
}): Promise<void> {
  const { teacherId, sectionId, schoolYear, tx } = params;
  const client = tx ?? prisma;

  if (!teacherId) {
    await client.workloadEntry.deleteMany({
      where: {
        sectionId,
        schoolYear,
        type: WorkloadType.ADVISORY_ROLE,
      },
    });
    return;
  }

  // Drop a previous adviser's row first: EnrollPro may have moved the advisory
  // before this sync, and the old row would otherwise double-count the load.
  await client.workloadEntry.deleteMany({
    where: {
      sectionId,
      schoolYear,
      type: WorkloadType.ADVISORY_ROLE,
      teacherId: { not: teacherId },
    },
  });

  const minutes = getAdvisoryEquivalentMinutes();
  await client.workloadEntry.upsert({
    where: {
      teacherId_sectionId_schoolYear_type: {
        teacherId,
        sectionId,
        schoolYear,
        type: WorkloadType.ADVISORY_ROLE,
      },
    },
    update: { minutes },
    create: {
      teacherId,
      sectionId,
      schoolYear,
      type: WorkloadType.ADVISORY_ROLE,
      minutes,
    },
  });
}
