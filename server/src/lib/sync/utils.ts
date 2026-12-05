/**
 * sync/utils.ts
 *
 * Shared utilities for all sync modules.
 * Re-exports from atlasUtils.ts and adds additional shared helpers.
 */

import { prisma } from '../prisma';
import type { GradeLevel } from '@prisma/client';
import { snapshotForDb } from '../studentSnapshot';
import { logger } from '../logger';
import { carryForwardRemedialCyclesForStudents } from '../remedial';

// Re-export everything from atlasUtils (the canonical source)
export {
  mapGradeLevel,
  resolveSubjectCode,
  resolveSubjectName,
  normalizeSubjectLabel,
  sanitizeSubjectName,
} from '../atlasUtils';

// ---------------------------------------------------------------------------
// Student/Enrollment upsert helpers
// ---------------------------------------------------------------------------

/**
 * Upsert a learner (student + enrollment) into SMART.
 * Used by both teacherSync and enrollproSync.
 */
export async function upsertLearner(
  learner: any,
  sectionId: string,
  schoolYear: string,
): Promise<boolean> {
  if (!learner?.lrn) return false;

  // Resolve address and guardian from multiple possible field names
  const incomingAddress = learner.address || learner.homeAddress || learner.currentAddress || null;
  const incomingGuardian = learner.parentGuardianName || learner.guardianName || null;
  const incomingGuardianContact = learner.parentGuardianContact || learner.guardianContact || null;

  // Resolve extended profile fields
  const incomingReligion = learner.religion || null;
  const incomingMotherTongue = learner.motherTongue || null;
  const incomingBarangay = learner.barangay || null;
  const incomingCity = learner.city || learner.municipality || null;
  const incomingProvince = learner.province || null;
  const incomingFatherName = learner.fatherName || learner.father?.name || null;
  const incomingFatherContact = learner.fatherContact || learner.father?.contact || null;
  const incomingMotherName = learner.motherName || learner.mother?.name || null;
  const incomingMotherContact = learner.motherContact || learner.mother?.contact || null;
  const incomingIpCommunity = learner.ipCommunity === true || String(learner.ipCommunity).toUpperCase() === 'YES';
  const incomingIs4Ps = learner.is4PsBeneficiary === true || String(learner.is4PsBeneficiary).toUpperCase() === 'YES';
  const incomingDisability = learner.disability && learner.disability !== 'NONE' ? learner.disability : null;
  const incomingIsBalikAral = learner.isBalikAral === true || String(learner.isBalikAral).toUpperCase() === 'YES';

  // R1-1: Pre-read enrollproId so we can backfill only when currently null.
  // Also pre-read enriched fields so the DPA-minimized feed never nulls them out.
  const existingStudent = await prisma.student.findUnique({
    where: { lrn: learner.lrn },
    select: {
      enrollproId: true,
      address: true, guardianName: true, guardianContact: true,
      religion: true, motherTongue: true, barangay: true, city: true, province: true,
      fatherName: true, fatherContact: true, motherName: true, motherContact: true,
      ipCommunity: true, is4PsBeneficiary: true, disability: true, isBalikAral: true,
    },
  });

  const incomingEnrollproId = Number(learner.id) || null;

  const student = await prisma.student.upsert({
    where: { lrn: learner.lrn },
    update: {
      firstName: learner.firstName,
      lastName: learner.lastName,
      middleName: learner.middleName ?? null,
      suffix: learner.extensionName ?? null,
      gender: learner.sex ?? null,
      birthDate: learner.birthdate ? new Date(learner.birthdate) : undefined,
      // Only overwrite enriched fields when the feed has a value — never null them out.
      // Integration v1 feeds are DPA-minimized (no parent/address fields); the enrichment
      // pass fills these from /students/:id, and this sync must not erase them.
      address: incomingAddress || existingStudent?.address || null,
      guardianName: incomingGuardian || existingStudent?.guardianName || null,
      guardianContact: incomingGuardianContact || existingStudent?.guardianContact || null,
      religion: incomingReligion || existingStudent?.religion || null,
      motherTongue: incomingMotherTongue || existingStudent?.motherTongue || null,
      barangay: incomingBarangay || existingStudent?.barangay || null,
      city: incomingCity || existingStudent?.city || null,
      province: incomingProvince || existingStudent?.province || null,
      fatherName: incomingFatherName || existingStudent?.fatherName || null,
      fatherContact: incomingFatherContact || existingStudent?.fatherContact || null,
      motherName: incomingMotherName || existingStudent?.motherName || null,
      motherContact: incomingMotherContact || existingStudent?.motherContact || null,
      ipCommunity: incomingIpCommunity || existingStudent?.ipCommunity || false,
      is4PsBeneficiary: incomingIs4Ps || existingStudent?.is4PsBeneficiary || false,
      disability: incomingDisability || existingStudent?.disability || null,
      isBalikAral: incomingIsBalikAral || existingStudent?.isBalikAral || false,
      // R1-1: Only backfill enrollproId when currently null (don't overwrite)
      ...(existingStudent?.enrollproId == null && incomingEnrollproId ? { enrollproId: incomingEnrollproId } : {}),
    },
    create: {
      lrn: learner.lrn,
      firstName: learner.firstName,
      lastName: learner.lastName,
      middleName: learner.middleName ?? null,
      suffix: learner.extensionName ?? null,
      gender: learner.sex ?? null,
      birthDate: learner.birthdate ? new Date(learner.birthdate) : null,
      address: incomingAddress,
      guardianName: incomingGuardian,
      guardianContact: incomingGuardianContact,
      religion: incomingReligion,
      motherTongue: incomingMotherTongue,
      barangay: incomingBarangay,
      city: incomingCity,
      province: incomingProvince,
      fatherName: incomingFatherName,
      fatherContact: incomingFatherContact,
      motherName: incomingMotherName,
      motherContact: incomingMotherContact,
      ipCommunity: incomingIpCommunity,
      is4PsBeneficiary: incomingIs4Ps,
      disability: incomingDisability,
      isBalikAral: incomingIsBalikAral,
      enrollproId: Number(learner.id) || null,
    },
  });
  await prisma.enrollment.upsert({
    where: { studentId_sectionId_schoolYear: { studentId: student.id, sectionId, schoolYear } },
    update: { status: 'ENROLLED' },
    create: {
      studentId: student.id, sectionId, schoolYear, status: 'ENROLLED',
      profileSnapshot: snapshotForDb(student) as any,
    },
  });

  // A learner re-enrolled in a later year carries their open remedial cycle:
  // PENDING → DEFERRED so the failed year can archive and the tracker shows
  // the obligation under the year they are now enrolled in.
  try {
    await carryForwardRemedialCyclesForStudents({ studentIds: [student.id], newSchoolYear: schoolYear });
  } catch (err: any) {
    logger.warn(`[sync/utils] Remedial carry-forward skipped for ${student.lrn}: ${err.message}`);
  }

  return true;
}

/**
 * Drop stale enrollments for a section after a fresh sync.
 *
 * DISABLED by the 2026-12-05 contract (EP-F1): a section roster is a filtered
 * view. A learner can be absent because of `PENDING_CONFIRMATION`,
 * `REMEDIAL_HOLD`, `FOR_REVISION`, or a transient/partial pull — not because
 * they left. Terminal statuses are reconciled from the explicit learner row in
 * `enrollproSync`; absence is never a lifecycle event.
 *
 * Kept as a no-op so callers do not need to change in this wave.
 */
export async function dropStaleEnrollments(
  _sectionId: string,
  _schoolYear: string,
  _freshLearners: any[],
): Promise<number> {
  logger.debug(
    `[sync/utils] dropStaleEnrollments disabled for section ${_sectionId} — absence is not a lifecycle event (EP-F1)`,
  );
  return 0;
}

/**
 * Upsert a section in SMART (create from Atlas/EnrollPro data if missing).
 * The stable EnrollPro section id wins over the mutable name: a rename must
 * update the same row instead of creating a second section.
 */
export async function upsertSection(
  name: string,
  gradeLevel: GradeLevel,
  schoolYear: string,
  adviserId?: string,
  enrollproSectionId?: number | null,
): Promise<any> {
  const stableId =
    enrollproSectionId != null && Number.isInteger(enrollproSectionId) && enrollproSectionId > 0
      ? enrollproSectionId
      : null;

  if (stableId != null) {
    const existing = await prisma.section.findFirst({
      where: { schoolYear, enrollproSectionId: stableId },
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
    if (existing) {
      return prisma.section.update({
        where: { id: existing.id },
        data: {
          name,
          gradeLevel,
          enrollproSectionId: stableId,
          ...(adviserId ? { adviserId } : {}),
        },
      });
    }
  }

  return (prisma.section as any).upsert({
    where: { name_gradeLevel_schoolYear: { name, gradeLevel, schoolYear } },
    update: {
      ...(adviserId ? { adviserId } : {}),
      ...(stableId != null ? { enrollproSectionId: stableId } : {}),
    },
    create: {
      name,
      gradeLevel,
      schoolYear,
      ...(adviserId ? { adviserId } : {}),
      ...(stableId != null ? { enrollproSectionId: stableId } : {}),
    },
  });
}
