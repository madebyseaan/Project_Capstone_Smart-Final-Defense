/**
 * registrar.ts — Zod schemas for registrar endpoints
 */

import { z } from 'zod';

const enrollmentStatusEnum = z.enum(['ENROLLED', 'DROPPED', 'TRANSFERRED']);
const termEnum = z.enum(['T1', 'T2', 'T3']);

// FIX-05a: an exit is a REASON on a DROPPED enrollment, never a status of its
// own. Both fields arrive together (or not at all); the DROPPED coupling is
// enforced in the route so the 400 can carry a stable machine code.
const exitReasonEnum = z.enum(['DECEASED']);
const exitDateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'exitEffectiveDate must be in YYYY-MM-DD format')
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, 'exitEffectiveDate must be a valid calendar date');

export const enrollmentStatusSchema = z.object({
  params: z.object({
    enrollmentId: z.string().min(1, 'enrollmentId is required'),
  }),
  body: z
    .object({
      status: enrollmentStatusEnum,
      exitReason: exitReasonEnum.optional(),
      exitEffectiveDate: exitDateString.optional(),
    })
    .refine((body) => (body.exitReason === undefined) === (body.exitEffectiveDate === undefined), {
      message: 'exitReason and exitEffectiveDate must be provided together',
      path: ['exitEffectiveDate'],
    }),
});

export const finalizeGradesSchema = z.object({
  body: z.object({
    sectionId: z.string().min(1, 'sectionId is required'),
    term: termEnum,
    subjectId: z.string().min(1, 'subjectId is required'),
    // RL-1a: optional explicit school year so the registrar can still finalize
    // an outgoing year after EnrollPro has rolled over.
    schoolYear: z.string().min(1, 'schoolYear must be a non-empty string').optional(),
  }),
});

export const unfinalizeGradesSchema = z.object({
  body: z.object({
    sectionId: z.string().min(1, 'sectionId is required'),
    term: termEnum,
    subjectId: z.string().min(1, 'subjectId is required'),
    schoolYear: z.string().min(1, 'schoolYear must be a non-empty string').optional(),
  }),
});

export const eosyFinalizeSchema = z.object({
  body: z.object({
    sectionId: z.string().min(1, 'sectionId is required'),
    schoolYear: z.string().min(1, 'schoolYear is required'),
    // Unfinalize only: explicitly acknowledge that completed remedial records
    // will be deleted along with the EOSY snapshots.
    force: z.boolean().optional().default(false),
  }),
});

export const eosyUnfinalizeAllSchema = z.object({
  body: z.object({
    schoolYear: z.string().min(1, 'schoolYear is required'),
  }),
});

export const eosyStatusQuerySchema = z.object({
  query: z.object({
    schoolYear: z.string().min(1, 'schoolYear is required'),
  }),
});

export const termFinalizationQuerySchema = z.object({
  query: z.object({
    schoolYear: z.string().min(1, 'schoolYear must be a non-empty string').optional(),
    term: termEnum.optional(),
  }),
});

export const correctionWindowQuerySchema = z.object({
  query: z.object({
    schoolYear: z.string().min(1).optional(),
    includeClosed: z.enum(["true", "false"]).optional(),
  }),
});

export const correctionWindowIdSchema = z.object({
  params: z.object({
    id: z.string().min(1, 'id is required'),
  }),
});

export const correctionWindowDeclineSchema = z.object({
  params: z.object({
    id: z.string().min(1, 'id is required'),
  }),
  body: z.object({
    reason: z.string().max(500).optional(),
  }),
});

export const termFinalizeSchema = z.object({
  body: z.object({
    sectionId: z.string().min(1, 'sectionId is required'),
    term: termEnum,
    schoolYear: z.string().min(1, 'schoolYear is required'),
    // Optional: finalize only the given subjects. Omit to finalize every subject.
    subjectIds: z.array(z.string().min(1)).min(1).optional(),
  }),
});

export const transfereeUpdateSchema = z.object({
  params: z.object({
    enrollmentId: z.string().min(1, 'enrollmentId is required'),
  }),
  body: z.object({
    previousSchool: z.string().min(1).max(200).optional(),
    lastGradeCompleted: z.string().max(100).optional(),
    transferCertNo: z.string().max(100).optional(),
    birthDate: z.string().datetime().optional(),
    gender: z.enum(['MALE', 'FEMALE']).optional(),
    transferInDate: z.string().datetime().optional(),
  }),
});

export const transfereeTagSchema = z.object({
  params: z.object({
    enrollmentId: z.string().min(1, 'enrollmentId is required'),
  }),
  body: z.object({
    transferInDate: z.string().datetime().optional(),
    reason: z.string().max(300).optional(),
  }),
});

// ---------------------------------------------------------------------------
// Prior-school (SF10/SF9) records — registrar manual entry
// See docs/REGISTRAR/SF10_SF9_IMPORT_PLAN.md
// ---------------------------------------------------------------------------

const externalGradeLevelEnum = z.enum(['GRADE_7', 'GRADE_8', 'GRADE_9', 'GRADE_10']);
const schoolYearLabel = z.string().regex(/^\d{4}-\d{4}$/, 'schoolYear must look like YYYY-YYYY');

// DepEd SF10 ratings/averages are whole numbers — coerce any decimals to integers.
const wholeScore = z.number().min(0).max(100).transform((n) => Math.round(n));

export const externalTermSchema = z.object({
  label: z.string().min(1).max(30),
  value: wholeScore,
});

export const externalSubjectSchema = z.object({
  subjectCode: z.string().max(50).optional(),
  subjectName: z.string().min(1).max(200),
  terms: z.array(externalTermSchema).max(8).optional(),
  finalRating: wholeScore.optional(),
  remarks: z.string().max(50).optional(),
  isNonPromotional: z.boolean().optional(),
});

export const externalRecordCreateSchema = z.object({
  params: z.object({ studentId: z.string().min(1, 'studentId is required') }),
  body: z.object({
    schoolYear: schoolYearLabel,
    gradeLevel: externalGradeLevelEnum,
    schoolName: z.string().min(1).max(200),
    schoolId: z.string().max(50).optional(),
    sectionName: z.string().max(100).optional(),
    adviserName: z.string().max(150).optional(),
    generalAverage: wholeScore.optional(),
    promotionStatus: z.string().max(50).optional(),
    formType: z.enum(['SF10', 'SF9']).optional(),
    isPartialYear: z.boolean().optional(),
    ocrRawText: z.string().max(20000).optional(),
    source: z.enum(['MANUAL', 'SF10_SCAN', 'SF9_SCAN', 'SF10_XLSX']).optional(),
    subjects: z.array(externalSubjectSchema).min(1).max(50),
  }),
});

export const externalRecordUpdateSchema = z.object({
  params: z.object({ id: z.string().min(1, 'id is required') }),
  body: z.object({
    schoolYear: schoolYearLabel.optional(),
    gradeLevel: externalGradeLevelEnum.optional(),
    schoolName: z.string().min(1).max(200).optional(),
    schoolId: z.string().max(50).optional(),
    sectionName: z.string().max(100).optional(),
    adviserName: z.string().max(150).optional(),
    generalAverage: wholeScore.optional(),
    promotionStatus: z.string().max(50).optional(),
    formType: z.enum(['SF10', 'SF9']).optional(),
    isPartialYear: z.boolean().optional(),
    subjects: z.array(externalSubjectSchema).min(1).max(50).optional(),
  }),
});

export const externalRecordIdSchema = z.object({
  params: z.object({ id: z.string().min(1, 'id is required') }),
});

export const externalRecordLockSchema = z.object({
  params: z.object({ id: z.string().min(1, 'id is required') }),
  body: z.object({ locked: z.boolean() }),
});

export const externalRecordStudentSchema = z.object({
  params: z.object({ studentId: z.string().min(1, 'studentId is required') }),
});

// ---------------------------------------------------------------------------
// SF10 profile (registrar-editable fields rendered on the SF10)
// The "Eligibility for JHS Enrolment" block is registrar-owned (EnrollPro does
// not provide it). Names / LRN remain EnrollPro-owned and are NOT accepted here.
// ---------------------------------------------------------------------------

const dateLike = z
  .string()
  .min(1)
  .refine((v) => !Number.isNaN(new Date(v).getTime()), 'Invalid date');

export const sf10ProfileUpdateSchema = z.object({
  params: z.object({ studentId: z.string().min(1, 'studentId is required') }),
  body: z.object({
    birthDate: dateLike.nullable().optional(),
    gender: z
      .preprocess((v) => {
        if (v == null) return v;
        const s = String(v).trim().toUpperCase();
        if (s === 'MALE' || s === 'M') return 'MALE';
        if (s === 'FEMALE' || s === 'F') return 'FEMALE';
        return v;
      }, z.enum(['MALE', 'FEMALE']).nullable())
      .optional(),
    previousSchool: z.string().max(200).nullable().optional(),
    lastGradeCompleted: z.string().max(100).nullable().optional(),
    transferCertNo: z.string().max(100).nullable().optional(),
    transferInDate: dateLike.nullable().optional(),
    elementarySchoolCompleter: z.boolean().optional(),
    elementarySchoolName: z.string().max(200).nullable().optional(),
    elementaryGeneralAverage: z.number().min(0).max(100).nullable().optional(),
    peptPasser: z.boolean().optional(),
    peptRating: z.number().min(0).max(100).nullable().optional(),
    peptExamDate: dateLike.nullable().optional(),
    alsAePasser: z.boolean().optional(),
  }),
});

/**
 * Batched document-availability lookup for the registrar Records Vault.
 * Read-only; used to avoid speculative 404s when opening a former student's file.
 */
export const documentsIndexSchema = z.object({
  body: z.object({
    studentIds: z.array(z.string().min(1)).min(1).max(200),
  }),
});
