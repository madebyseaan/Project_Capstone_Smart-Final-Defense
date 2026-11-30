-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "ExternalRecordSource" AS ENUM ('MANUAL', 'SF10_SCAN', 'SF9_SCAN', 'SF10_XLSX');

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('TEACHER', 'ADMIN', 'REGISTRAR');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "GradeStatus" AS ENUM ('DRAFT', 'FINALIZED', 'LOCKED');

-- CreateEnum
CREATE TYPE "GradingMode" AS ENUM ('TRANSMUTED', 'ZERO_BASED');

-- CreateEnum
CREATE TYPE "ObservedValueRating" AS ENUM ('AO', 'SO', 'RO', 'NO');

-- CreateEnum
CREATE TYPE "Term" AS ENUM ('T1', 'T2', 'T3');

-- CreateEnum
CREATE TYPE "GradeLevel" AS ENUM ('GRADE_7', 'GRADE_8', 'GRADE_9', 'GRADE_10');

-- CreateEnum
CREATE TYPE "SubjectType" AS ENUM ('CORE', 'MAPEH', 'TLE', 'MATH_SCIENCE');

-- CreateEnum
CREATE TYPE "ClassificationSource" AS ENUM ('ATLAS', 'INFERRED', 'ADMIN');

-- CreateEnum
CREATE TYPE "WorkloadType" AS ENUM ('ADVISORY_ROLE');

-- CreateEnum
CREATE TYPE "AttendanceStatus" AS ENUM ('PRESENT', 'ABSENT', 'LATE', 'EXCUSED');

-- CreateEnum
CREATE TYPE "EnrollmentStatus" AS ENUM ('ENROLLED', 'PENDING', 'DROPPED', 'TRANSFERRED');

-- CreateEnum
CREATE TYPE "PromotionStatus" AS ENUM ('PROMOTED', 'CONDITIONALLY_PROMOTED', 'RETAINED', 'JHS_COMPLETER');

-- CreateEnum
CREATE TYPE "Sf9EligibilityStatus" AS ENUM ('PROMOTED', 'CONDITIONALLY_PROMOTED', 'RETAINED');

-- CreateEnum
CREATE TYPE "AuditAction" AS ENUM ('CREATE', 'UPDATE', 'DELETE', 'LOGIN', 'LOGOUT', 'CONFIG');

-- CreateEnum
CREATE TYPE "AuditSeverity" AS ENUM ('INFO', 'WARNING', 'CRITICAL');

-- CreateEnum
CREATE TYPE "FormType" AS ENUM ('SF1', 'SF2', 'SF3', 'SF4', 'SF5', 'SF6', 'SF8', 'SF9', 'SF10', 'SF7');

-- CreateEnum
CREATE TYPE "EditRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'WINDOW_OPEN', 'REFINALIZED', 'DECLINED');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "enrollproSubject" TEXT,
    "lastEnrollProAuthAt" TIMESTAMP(3),
    "atlasSubject" TEXT,
    "aimsUserId" TEXT,
    "suspendedAt" TIMESTAMP(3),
    "suspendedBy" TEXT,
    "suspensionReason" TEXT,
    "deactivatedAt" TIMESTAMP(3),
    "deactivatedBy" TEXT,
    "deactivationReason" TEXT,
    "firstName" TEXT,
    "lastName" TEXT,
    "email" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Teacher" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "specialization" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Teacher_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefreshToken" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "familyId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanionSsoCode" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanionSsoCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Student" (
    "id" TEXT NOT NULL,
    "lrn" TEXT NOT NULL,
    "enrollproId" INTEGER,
    "firstName" TEXT NOT NULL,
    "middleName" TEXT,
    "lastName" TEXT NOT NULL,
    "suffix" TEXT,
    "birthDate" TIMESTAMP(3),
    "gender" TEXT,
    "address" TEXT,
    "guardianName" TEXT,
    "guardianContact" TEXT,
    "religion" TEXT,
    "motherTongue" TEXT,
    "barangay" TEXT,
    "city" TEXT,
    "province" TEXT,
    "fatherName" TEXT,
    "fatherContact" TEXT,
    "motherName" TEXT,
    "motherContact" TEXT,
    "ipCommunity" BOOLEAN DEFAULT false,
    "is4PsBeneficiary" BOOLEAN DEFAULT false,
    "disability" TEXT,
    "isBalikAral" BOOLEAN DEFAULT false,
    "previousSchool" TEXT,
    "lastGradeCompleted" TEXT,
    "transferCertNo" TEXT,
    "originatingSchoolId" TEXT,
    "previousGenAve" DOUBLE PRECISION,
    "hasPsa" BOOLEAN,
    "elementarySchoolCompleter" BOOLEAN DEFAULT false,
    "elementarySchoolName" TEXT,
    "elementaryGeneralAverage" DOUBLE PRECISION,
    "peptPasser" BOOLEAN DEFAULT false,
    "peptRating" DOUBLE PRECISION,
    "peptExamDate" TIMESTAMP(3),
    "alsAePasser" BOOLEAN DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Student_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Section" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "gradeLevel" "GradeLevel" NOT NULL,
    "schoolYear" TEXT NOT NULL,
    "enrollproSectionId" INTEGER,
    "adviserId" TEXT,
    "program" TEXT NOT NULL DEFAULT 'REGULAR',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Section_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Subject" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "displayName" TEXT,
    "description" TEXT,
    "type" "SubjectType" NOT NULL DEFAULT 'CORE',
    "writtenWorkWeight" INTEGER,
    "perfTaskWeight" INTEGER,
    "quarterlyAssessWeight" INTEGER,
    "isNonPromotional" BOOLEAN NOT NULL DEFAULT false,
    "gradingProfileKey" TEXT,
    "declaredGradingProfileKey" TEXT,
    "programCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isCoreCurriculum" BOOLEAN,
    "learningAreaCode" TEXT,
    "learningAreaLabel" TEXT,
    "componentOf" TEXT,
    "displayOrder" INTEGER,
    "classificationSource" "ClassificationSource" NOT NULL DEFAULT 'INFERRED',
    "classificationUpdatedAt" TIMESTAMP(3),
    "classificationSyncedAt" TIMESTAMP(3),
    "needsReview" BOOLEAN NOT NULL DEFAULT false,
    "needsReviewReason" TEXT,
    "effectiveFrom" TEXT,
    "retiredAt" TIMESTAMP(3),
    "retiredReason" TEXT,
    "atlasClassification" JSONB,
    "rotationTermGroupId" TEXT,
    "rotationTermRank" INTEGER,
    "rotationOutputLabel" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Subject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClassAssignment" (
    "id" TEXT NOT NULL,
    "teacherId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "schoolYear" TEXT NOT NULL,
    "gradingProfileKey" TEXT,
    "teachingMinutes" INTEGER,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "archivedAt" TIMESTAMP(3),
    "archivedReason" TEXT,
    "successorTeacherId" TEXT,
    "source" TEXT NOT NULL DEFAULT 'SYNC',
    "aimsCourseId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClassAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScheduleEntry" (
    "id" TEXT NOT NULL,
    "teacherId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "schoolYear" TEXT NOT NULL,
    "termIndex" INTEGER,
    "day" TEXT NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "roomId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScheduleEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AtlasCrosswalk" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "atlasId" INTEGER NOT NULL,
    "schoolYear" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "detail" TEXT,
    "smartId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AtlasCrosswalk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AtlasScheduleMeta" (
    "id" SERIAL NOT NULL,
    "schoolYear" TEXT NOT NULL,
    "source" JSONB,
    "terms" JSONB,
    "specialEvents" JSONB,
    "timeSlots" JSONB,
    "activeTermIndex" INTEGER,
    "conflict" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AtlasScheduleMeta_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Enrollment" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "schoolYear" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "status" "EnrollmentStatus" NOT NULL DEFAULT 'ENROLLED',
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" TIMESTAMP(3),
    "archivedReason" TEXT,
    "dropOutDate" TIMESTAMP(3),
    "transferOutDate" TIMESTAMP(3),
    "dropOutReason" TEXT,
    "transferInDate" TIMESTAMP(3),
    "enrollproApplicationId" TEXT,
    "sf9EligibilityStatus" "Sf9EligibilityStatus",
    "conditionalSubjectCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hasSf9" BOOLEAN,
    "isTemporarilyEnrolled" BOOLEAN,
    "transfereeDetailsSyncedAt" TIMESTAMP(3),
    "profileSnapshot" JSONB,
    "promotionStatus" "PromotionStatus",
    "promotedToGradeLevel" "GradeLevel",

    CONSTRAINT "Enrollment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExternalSchoolRecord" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "schoolYear" TEXT NOT NULL,
    "gradeLevel" "GradeLevel" NOT NULL,
    "schoolName" TEXT NOT NULL,
    "schoolId" TEXT,
    "sectionName" TEXT,
    "adviserName" TEXT,
    "generalAverage" DOUBLE PRECISION,
    "promotionStatus" TEXT,
    "formType" TEXT NOT NULL DEFAULT 'SF10',
    "isPartialYear" BOOLEAN NOT NULL DEFAULT false,
    "source" "ExternalRecordSource" NOT NULL DEFAULT 'MANUAL',
    "ocrRawText" TEXT,
    "ocrParserVersion" TEXT,
    "confidence" DOUBLE PRECISION,
    "verifiedById" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExternalSchoolRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExternalSubjectRecord" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "subjectCode" TEXT,
    "subjectName" TEXT NOT NULL,
    "terms" JSONB,
    "finalRating" DOUBLE PRECISION,
    "remarks" TEXT,
    "isNonPromotional" BOOLEAN NOT NULL DEFAULT false,
    "confidence" DOUBLE PRECISION,
    "needsReview" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ExternalSubjectRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Grade" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "classAssignmentId" TEXT NOT NULL,
    "term" "Term" NOT NULL,
    "writtenWorkScores" JSONB,
    "perfTaskScores" JSONB,
    "examScores" JSONB,
    "quarterlyAssessScore" DOUBLE PRECISION,
    "quarterlyAssessMax" DOUBLE PRECISION DEFAULT 100,
    "qaDescription" TEXT,
    "qaDate" TEXT,
    "qaSource" TEXT,
    "qaAssessmentId" TEXT,
    "writtenWorkPS" DOUBLE PRECISION,
    "perfTaskPS" DOUBLE PRECISION,
    "quarterlyAssessPS" DOUBLE PRECISION,
    "initialGrade" DOUBLE PRECISION,
    "quarterlyGrade" DOUBLE PRECISION,
    "remarks" TEXT,
    "qualitativeDescriptor" TEXT,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" TIMESTAMP(3),
    "archivedReason" TEXT,
    "status" "GradeStatus" NOT NULL DEFAULT 'DRAFT',
    "finalizedBy" TEXT,
    "finalizedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Grade_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GradeSnapshot" (
    "id" TEXT NOT NULL,
    "gradeId" TEXT,
    "studentId" TEXT NOT NULL,
    "classAssignmentId" TEXT NOT NULL,
    "teacherId" TEXT NOT NULL,
    "subjectCode" TEXT NOT NULL,
    "subjectName" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "sectionName" TEXT NOT NULL,
    "schoolYear" TEXT NOT NULL,
    "term" "Term" NOT NULL,
    "snapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GradeSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Attendance" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "status" "AttendanceStatus" NOT NULL DEFAULT 'PRESENT',
    "remarks" TEXT,
    "recordedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Attendance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkloadEntry" (
    "id" TEXT NOT NULL,
    "teacherId" TEXT NOT NULL,
    "sectionId" TEXT,
    "classAssignmentId" TEXT,
    "schoolYear" TEXT NOT NULL,
    "type" "WorkloadType" NOT NULL,
    "minutes" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkloadEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "action" "AuditAction" NOT NULL,
    "userId" TEXT,
    "userName" TEXT NOT NULL,
    "userRole" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT,
    "details" TEXT NOT NULL,
    "ipAddress" TEXT,
    "severity" "AuditSeverity" NOT NULL DEFAULT 'INFO',
    "metadata" JSONB,
    "userAgent" TEXT,
    "browser" TEXT,
    "os" TEXT,
    "deviceType" TEXT,
    "network" TEXT,
    "outcome" TEXT,
    "requestMethod" TEXT,
    "requestPath" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyncHistory" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3) NOT NULL,
    "enrollpro" JSONB,
    "atlas" JSONB,
    "branding" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SyncHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SchoolYear" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "externalId" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "gradingMode" "GradingMode" NOT NULL DEFAULT 'TRANSMUTED',
    "termLabelT1" TEXT NOT NULL DEFAULT 'Term 1',
    "termLabelT2" TEXT NOT NULL DEFAULT 'Term 2',
    "termLabelT3" TEXT NOT NULL DEFAULT 'Term 3',
    "startDate" TIMESTAMP(3),
    "endDate" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "schoolSettingsSnapshot" JSONB,

    CONSTRAINT "SchoolYear_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeacherYearArchive" (
    "id" TEXT NOT NULL,
    "schoolYearId" TEXT NOT NULL,
    "schoolYear" TEXT NOT NULL,
    "teacherId" TEXT NOT NULL,
    "teacherUserId" TEXT,
    "employeeId" TEXT,
    "teacherName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "encoding" TEXT NOT NULL DEFAULT 'gzip',
    "payload" BYTEA,
    "rawBytes" INTEGER,
    "compressedBytes" INTEGER,
    "checksum" TEXT,
    "stats" JSONB,
    "dataQuality" JSONB,
    "source" TEXT NOT NULL DEFAULT 'ROLLOVER',
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeacherYearArchive_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "YearGradeLock" (
    "id" TEXT NOT NULL,
    "schoolYearId" TEXT NOT NULL,
    "isLocked" BOOLEAN NOT NULL DEFAULT false,
    "lockedBy" TEXT,
    "lockedAt" TIMESTAMP(3),
    "unlockedBy" TEXT,
    "unlockedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "YearGradeLock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TermGradeLock" (
    "id" TEXT NOT NULL,
    "schoolYearId" TEXT NOT NULL,
    "term" "Term" NOT NULL,
    "isLocked" BOOLEAN NOT NULL DEFAULT false,
    "lockedBy" TEXT,
    "lockedAt" TIMESTAMP(3),
    "unlockedBy" TEXT,
    "unlockedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TermGradeLock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SystemSettings" (
    "id" TEXT NOT NULL DEFAULT 'main',
    "schoolName" TEXT NOT NULL DEFAULT 'Sample High School',
    "schoolId" TEXT NOT NULL DEFAULT '123456',
    "division" TEXT NOT NULL DEFAULT 'Division of Sample City',
    "region" TEXT NOT NULL DEFAULT 'Region IV-A CALABARZON',
    "district" TEXT NOT NULL DEFAULT '',
    "schoolHeadName" TEXT,
    "address" TEXT,
    "contactNumber" TEXT,
    "email" TEXT,
    "currentSchoolYear" TEXT NOT NULL DEFAULT '2025-2026',
    "schoolYearId" TEXT,
    "currentTerm" "Term" NOT NULL DEFAULT 'T1',
    "logoUrl" TEXT,
    "primaryColor" TEXT NOT NULL DEFAULT '#6366f1',
    "secondaryColor" TEXT NOT NULL DEFAULT '#8b5cf6',
    "accentColor" TEXT NOT NULL DEFAULT '#06b6d4',
    "sessionTimeout" INTEGER NOT NULL DEFAULT 30,
    "maxLoginAttempts" INTEGER NOT NULL DEFAULT 5,
    "passwordMinLength" INTEGER NOT NULL DEFAULT 8,
    "requireSpecialChar" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "autoAdvanceTerm" BOOLEAN NOT NULL DEFAULT false,
    "t1EndDate" TIMESTAMP(3),
    "t1StartDate" TIMESTAMP(3),
    "t2EndDate" TIMESTAMP(3),
    "t2StartDate" TIMESTAMP(3),
    "t3EndDate" TIMESTAMP(3),
    "t3StartDate" TIMESTAMP(3),
    "termDatesDerived" BOOLEAN NOT NULL DEFAULT false,
    "lastEnrollProSync" TIMESTAMP(3),
    "gradeLock" BOOLEAN NOT NULL DEFAULT false,
    "transitionLock" BOOLEAN NOT NULL DEFAULT false,
    "transitionNote" TEXT,
    "auditLogRetentionDays" INTEGER NOT NULL DEFAULT 365,
    "syncHistoryRetentionDays" INTEGER NOT NULL DEFAULT 90,
    "gradeSnapshotRetentionDays" INTEGER NOT NULL DEFAULT 0,
    "enrollproUrl" TEXT,
    "enrollproAccountName" TEXT,
    "enrollproPassword" TEXT,
    "enrollproIntegrationKey" TEXT,
    "atlasEmptyLoadSeenAt" TIMESTAMP(3),
    "atlasAppliedVersion" INTEGER,
    "atlasAppliedScope" TEXT,
    "atlasAppliedAt" TIMESTAMP(3),

    CONSTRAINT "SystemSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GradingConfig" (
    "id" TEXT NOT NULL,
    "subjectType" "SubjectType" NOT NULL,
    "writtenWorkWeight" INTEGER NOT NULL,
    "performanceTaskWeight" INTEGER NOT NULL,
    "quarterlyAssessWeight" INTEGER NOT NULL,
    "isDepEdDefault" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GradingConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GradingProfile" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "schoolYear" TEXT NOT NULL,
    "writtenWorkWeight" INTEGER NOT NULL,
    "performanceTaskWeight" INTEGER NOT NULL,
    "quarterlyAssessWeight" INTEGER NOT NULL,
    "templateGroup" TEXT NOT NULL DEFAULT 'CORE',
    "isDepEdDefault" BOOLEAN NOT NULL DEFAULT true,
    "source" TEXT NOT NULL DEFAULT 'SYSTEM',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GradingProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransmutationEntry" (
    "id" TEXT NOT NULL,
    "minGrade" DOUBLE PRECISION NOT NULL,
    "maxGrade" DOUBLE PRECISION NOT NULL,
    "transmutedGrade" INTEGER NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TransmutationEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExcelTemplate" (
    "id" TEXT NOT NULL,
    "formType" "FormType" NOT NULL,
    "formName" TEXT NOT NULL,
    "description" TEXT,
    "filePath" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "placeholders" JSONB,
    "instructions" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "uploadedBy" TEXT NOT NULL,
    "uploadedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "sheetName" TEXT,

    CONSTRAINT "ExcelTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AimsScore" (
    "id" TEXT NOT NULL,
    "classAssignmentId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "term" "Term" NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "assessmentTitle" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "pointsEarned" DOUBLE PRECISION NOT NULL,
    "maxPoints" DOUBLE PRECISION NOT NULL,
    "isRemedial" BOOLEAN NOT NULL DEFAULT false,
    "attemptNumber" INTEGER NOT NULL DEFAULT 1,
    "gradedAt" TIMESTAMP(3),
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "importedAt" TIMESTAMP(3),
    "importedPointsEarned" DOUBLE PRECISION,
    "importedMaxPoints" DOUBLE PRECISION,
    "importedAttemptNumber" INTEGER,
    "importedTerm" "Term",

    CONSTRAINT "AimsScore_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcrSync" (
    "id" TEXT NOT NULL,
    "classAssignmentId" TEXT NOT NULL,
    "term" "Term" NOT NULL,
    "lastSyncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EcrSync_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RemedialClass" (
    "id" TEXT NOT NULL,
    "enrollmentId" TEXT NOT NULL,
    "schoolYear" TEXT NOT NULL,
    "gradeLevel" "GradeLevel" NOT NULL,
    "subjectCode" TEXT NOT NULL,
    "subjectName" TEXT NOT NULL,
    "originalGrade" DOUBLE PRECISION NOT NULL,
    "remedialMark" DOUBLE PRECISION,
    "recomputedGrade" DOUBLE PRECISION,
    "outcome" TEXT,
    "conductedFrom" TIMESTAMP(3),
    "conductedTo" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RemedialClass_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudentObservedValue" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "schoolYear" TEXT NOT NULL,
    "term" "Term" NOT NULL,
    "behaviorCode" TEXT NOT NULL,
    "rating" "ObservedValueRating" NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudentObservedValue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GradeEditRequest" (
    "id" TEXT NOT NULL,
    "teacherId" TEXT NOT NULL,
    "teacherName" TEXT NOT NULL,
    "term" TEXT NOT NULL,
    "schoolYear" TEXT NOT NULL,
    "gradeLevel" TEXT,
    "section" TEXT,
    "subject" TEXT,
    "classAssignmentId" TEXT,
    "reason" TEXT NOT NULL,
    "status" "EditRequestStatus" NOT NULL DEFAULT 'PENDING',
    "approvedById" TEXT,
    "approvedByName" TEXT,
    "expiresAt" TIMESTAMP(3),
    "windowRequired" BOOLEAN NOT NULL DEFAULT false,
    "approvedHours" INTEGER,
    "windowOpenedAt" TIMESTAMP(3),
    "windowOpenedById" TEXT,
    "windowOpenedByName" TEXT,
    "windowClosedAt" TIMESTAMP(3),
    "refinalizedAt" TIMESTAMP(3),
    "refinalizedById" TEXT,
    "refinalizedByName" TEXT,
    "declineReason" TEXT,
    "unfinalizedGradeCount" INTEGER NOT NULL DEFAULT 0,
    "baseline" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GradeEditRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE UNIQUE INDEX "User_enrollproSubject_key" ON "User"("enrollproSubject");

-- CreateIndex
CREATE UNIQUE INDEX "User_atlasSubject_key" ON "User"("atlasSubject");

-- CreateIndex
CREATE UNIQUE INDEX "User_aimsUserId_key" ON "User"("aimsUserId");

-- CreateIndex
CREATE UNIQUE INDEX "Teacher_userId_key" ON "Teacher"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Teacher_employeeId_key" ON "Teacher"("employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "RefreshToken_token_key" ON "RefreshToken"("token");

-- CreateIndex
CREATE INDEX "RefreshToken_userId_idx" ON "RefreshToken"("userId");

-- CreateIndex
CREATE INDEX "RefreshToken_familyId_idx" ON "RefreshToken"("familyId");

-- CreateIndex
CREATE INDEX "RefreshToken_expiresAt_idx" ON "RefreshToken"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "CompanionSsoCode_codeHash_key" ON "CompanionSsoCode"("codeHash");

-- CreateIndex
CREATE INDEX "CompanionSsoCode_userId_idx" ON "CompanionSsoCode"("userId");

-- CreateIndex
CREATE INDEX "CompanionSsoCode_expiresAt_idx" ON "CompanionSsoCode"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Student_lrn_key" ON "Student"("lrn");

-- CreateIndex
CREATE UNIQUE INDEX "Student_enrollproId_key" ON "Student"("enrollproId");

-- CreateIndex
CREATE INDEX "Student_lastName_firstName_idx" ON "Student"("lastName", "firstName");

-- CreateIndex
CREATE INDEX "Section_enrollproSectionId_schoolYear_idx" ON "Section"("enrollproSectionId", "schoolYear");

-- CreateIndex
CREATE INDEX "Section_gradeLevel_schoolYear_idx" ON "Section"("gradeLevel", "schoolYear");

-- CreateIndex
CREATE UNIQUE INDEX "Section_name_gradeLevel_schoolYear_key" ON "Section"("name", "gradeLevel", "schoolYear");

-- CreateIndex
CREATE UNIQUE INDEX "Subject_code_key" ON "Subject"("code");

-- CreateIndex
CREATE INDEX "ClassAssignment_schoolYear_idx" ON "ClassAssignment"("schoolYear");

-- CreateIndex
CREATE INDEX "ClassAssignment_teacherId_idx" ON "ClassAssignment"("teacherId");

-- CreateIndex
CREATE INDEX "ClassAssignment_sectionId_idx" ON "ClassAssignment"("sectionId");

-- CreateIndex
CREATE INDEX "ClassAssignment_subjectId_idx" ON "ClassAssignment"("subjectId");

-- CreateIndex
CREATE UNIQUE INDEX "ClassAssignment_teacherId_subjectId_sectionId_schoolYear_key" ON "ClassAssignment"("teacherId", "subjectId", "sectionId", "schoolYear");

-- CreateIndex
CREATE INDEX "ScheduleEntry_teacherId_schoolYear_idx" ON "ScheduleEntry"("teacherId", "schoolYear");

-- CreateIndex
CREATE INDEX "ScheduleEntry_sectionId_idx" ON "ScheduleEntry"("sectionId");

-- CreateIndex
CREATE UNIQUE INDEX "ScheduleEntry_teacherId_subjectId_sectionId_schoolYear_day__key" ON "ScheduleEntry"("teacherId", "subjectId", "sectionId", "schoolYear", "day", "startTime");

-- CreateIndex
CREATE INDEX "AtlasCrosswalk_schoolYear_idx" ON "AtlasCrosswalk"("schoolYear");

-- CreateIndex
CREATE UNIQUE INDEX "AtlasCrosswalk_kind_atlasId_schoolYear_key" ON "AtlasCrosswalk"("kind", "atlasId", "schoolYear");

-- CreateIndex
CREATE UNIQUE INDEX "AtlasScheduleMeta_schoolYear_key" ON "AtlasScheduleMeta"("schoolYear");

-- CreateIndex
CREATE INDEX "Enrollment_schoolYear_status_idx" ON "Enrollment"("schoolYear", "status");

-- CreateIndex
CREATE INDEX "Enrollment_sectionId_schoolYear_status_idx" ON "Enrollment"("sectionId", "schoolYear", "status");

-- CreateIndex
CREATE INDEX "Enrollment_studentId_schoolYear_idx" ON "Enrollment"("studentId", "schoolYear");

-- CreateIndex
CREATE UNIQUE INDEX "Enrollment_studentId_sectionId_schoolYear_key" ON "Enrollment"("studentId", "sectionId", "schoolYear");

-- CreateIndex
CREATE INDEX "ExternalSchoolRecord_studentId_idx" ON "ExternalSchoolRecord"("studentId");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalSchoolRecord_studentId_schoolYear_gradeLevel_school_key" ON "ExternalSchoolRecord"("studentId", "schoolYear", "gradeLevel", "schoolName");

-- CreateIndex
CREATE INDEX "ExternalSubjectRecord_recordId_idx" ON "ExternalSubjectRecord"("recordId");

-- CreateIndex
CREATE INDEX "Grade_studentId_idx" ON "Grade"("studentId");

-- CreateIndex
CREATE INDEX "Grade_classAssignmentId_idx" ON "Grade"("classAssignmentId");

-- CreateIndex
CREATE INDEX "Grade_status_idx" ON "Grade"("status");

-- CreateIndex
CREATE UNIQUE INDEX "Grade_studentId_classAssignmentId_term_key" ON "Grade"("studentId", "classAssignmentId", "term");

-- CreateIndex
CREATE INDEX "GradeSnapshot_studentId_classAssignmentId_term_idx" ON "GradeSnapshot"("studentId", "classAssignmentId", "term");

-- CreateIndex
CREATE INDEX "GradeSnapshot_classAssignmentId_term_idx" ON "GradeSnapshot"("classAssignmentId", "term");

-- CreateIndex
CREATE INDEX "GradeSnapshot_teacherId_createdAt_idx" ON "GradeSnapshot"("teacherId", "createdAt");

-- CreateIndex
CREATE INDEX "GradeSnapshot_gradeId_idx" ON "GradeSnapshot"("gradeId");

-- CreateIndex
CREATE INDEX "Attendance_sectionId_date_idx" ON "Attendance"("sectionId", "date");

-- CreateIndex
CREATE INDEX "Attendance_studentId_idx" ON "Attendance"("studentId");

-- CreateIndex
CREATE INDEX "Attendance_date_idx" ON "Attendance"("date");

-- CreateIndex
CREATE UNIQUE INDEX "Attendance_studentId_sectionId_date_key" ON "Attendance"("studentId", "sectionId", "date");

-- CreateIndex
CREATE INDEX "WorkloadEntry_teacherId_schoolYear_idx" ON "WorkloadEntry"("teacherId", "schoolYear");

-- CreateIndex
CREATE INDEX "WorkloadEntry_type_schoolYear_idx" ON "WorkloadEntry"("type", "schoolYear");

-- CreateIndex
CREATE INDEX "WorkloadEntry_sectionId_idx" ON "WorkloadEntry"("sectionId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkloadEntry_teacherId_sectionId_schoolYear_type_key" ON "WorkloadEntry"("teacherId", "sectionId", "schoolYear", "type");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_userId_idx" ON "AuditLog"("userId");

-- CreateIndex
CREATE INDEX "AuditLog_action_idx" ON "AuditLog"("action");

-- CreateIndex
CREATE INDEX "AuditLog_targetType_idx" ON "AuditLog"("targetType");

-- CreateIndex
CREATE INDEX "AuditLog_network_idx" ON "AuditLog"("network");

-- CreateIndex
CREATE INDEX "AuditLog_deviceType_idx" ON "AuditLog"("deviceType");

-- CreateIndex
CREATE INDEX "AuditLog_outcome_idx" ON "AuditLog"("outcome");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_action_idx" ON "AuditLog"("createdAt", "action");

-- CreateIndex
CREATE INDEX "SyncHistory_createdAt_idx" ON "SyncHistory"("createdAt");

-- CreateIndex
CREATE INDEX "SyncHistory_status_idx" ON "SyncHistory"("status");

-- CreateIndex
CREATE INDEX "SyncHistory_source_idx" ON "SyncHistory"("source");

-- CreateIndex
CREATE UNIQUE INDEX "SchoolYear_label_key" ON "SchoolYear"("label");

-- CreateIndex
CREATE UNIQUE INDEX "SchoolYear_externalId_key" ON "SchoolYear"("externalId");

-- CreateIndex
CREATE INDEX "TeacherYearArchive_schoolYear_status_idx" ON "TeacherYearArchive"("schoolYear", "status");

-- CreateIndex
CREATE INDEX "TeacherYearArchive_teacherId_idx" ON "TeacherYearArchive"("teacherId");

-- CreateIndex
CREATE UNIQUE INDEX "TeacherYearArchive_schoolYearId_teacherId_key" ON "TeacherYearArchive"("schoolYearId", "teacherId");

-- CreateIndex
CREATE UNIQUE INDEX "YearGradeLock_schoolYearId_key" ON "YearGradeLock"("schoolYearId");

-- CreateIndex
CREATE UNIQUE INDEX "TermGradeLock_schoolYearId_term_key" ON "TermGradeLock"("schoolYearId", "term");

-- CreateIndex
CREATE UNIQUE INDEX "GradingConfig_subjectType_key" ON "GradingConfig"("subjectType");

-- CreateIndex
CREATE INDEX "GradingProfile_schoolYear_idx" ON "GradingProfile"("schoolYear");

-- CreateIndex
CREATE UNIQUE INDEX "GradingProfile_key_schoolYear_key" ON "GradingProfile"("key", "schoolYear");

-- CreateIndex
CREATE INDEX "TransmutationEntry_minGrade_idx" ON "TransmutationEntry"("minGrade");

-- CreateIndex
CREATE UNIQUE INDEX "ExcelTemplate_formType_key" ON "ExcelTemplate"("formType");

-- CreateIndex
CREATE INDEX "ExcelTemplate_formType_idx" ON "ExcelTemplate"("formType");

-- CreateIndex
CREATE INDEX "ExcelTemplate_isActive_idx" ON "ExcelTemplate"("isActive");

-- CreateIndex
CREATE INDEX "ExcelTemplate_filePath_idx" ON "ExcelTemplate"("filePath");

-- CreateIndex
CREATE INDEX "AimsScore_classAssignmentId_term_idx" ON "AimsScore"("classAssignmentId", "term");

-- CreateIndex
CREATE INDEX "AimsScore_studentId_idx" ON "AimsScore"("studentId");

-- CreateIndex
CREATE UNIQUE INDEX "AimsScore_classAssignmentId_studentId_assessmentId_key" ON "AimsScore"("classAssignmentId", "studentId", "assessmentId");

-- CreateIndex
CREATE UNIQUE INDEX "EcrSync_classAssignmentId_term_key" ON "EcrSync"("classAssignmentId", "term");

-- CreateIndex
CREATE INDEX "RemedialClass_status_idx" ON "RemedialClass"("status");

-- CreateIndex
CREATE INDEX "RemedialClass_schoolYear_idx" ON "RemedialClass"("schoolYear");

-- CreateIndex
CREATE UNIQUE INDEX "RemedialClass_enrollmentId_subjectCode_key" ON "RemedialClass"("enrollmentId", "subjectCode");

-- CreateIndex
CREATE INDEX "StudentObservedValue_studentId_schoolYear_term_idx" ON "StudentObservedValue"("studentId", "schoolYear", "term");

-- CreateIndex
CREATE INDEX "StudentObservedValue_schoolYear_term_idx" ON "StudentObservedValue"("schoolYear", "term");

-- CreateIndex
CREATE UNIQUE INDEX "StudentObservedValue_studentId_schoolYear_term_behaviorCode_key" ON "StudentObservedValue"("studentId", "schoolYear", "term", "behaviorCode");

-- CreateIndex
CREATE INDEX "GradeEditRequest_status_idx" ON "GradeEditRequest"("status");

-- CreateIndex
CREATE INDEX "GradeEditRequest_teacherId_idx" ON "GradeEditRequest"("teacherId");

-- CreateIndex
CREATE INDEX "GradeEditRequest_createdAt_idx" ON "GradeEditRequest"("createdAt");

-- CreateIndex
CREATE INDEX "GradeEditRequest_status_schoolYear_idx" ON "GradeEditRequest"("status", "schoolYear");

-- CreateIndex
CREATE INDEX "GradeEditRequest_windowRequired_status_idx" ON "GradeEditRequest"("windowRequired", "status");

-- CreateIndex
CREATE INDEX "GradeEditRequest_classAssignmentId_term_idx" ON "GradeEditRequest"("classAssignmentId", "term");

-- AddForeignKey
ALTER TABLE "Teacher" ADD CONSTRAINT "Teacher_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanionSsoCode" ADD CONSTRAINT "CompanionSsoCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Section" ADD CONSTRAINT "Section_adviserId_fkey" FOREIGN KEY ("adviserId") REFERENCES "Teacher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassAssignment" ADD CONSTRAINT "ClassAssignment_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "Section"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassAssignment" ADD CONSTRAINT "ClassAssignment_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "Subject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassAssignment" ADD CONSTRAINT "ClassAssignment_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduleEntry" ADD CONSTRAINT "ScheduleEntry_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduleEntry" ADD CONSTRAINT "ScheduleEntry_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "Subject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduleEntry" ADD CONSTRAINT "ScheduleEntry_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "Section"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "Section"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalSchoolRecord" ADD CONSTRAINT "ExternalSchoolRecord_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalSubjectRecord" ADD CONSTRAINT "ExternalSubjectRecord_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "ExternalSchoolRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Grade" ADD CONSTRAINT "Grade_classAssignmentId_fkey" FOREIGN KEY ("classAssignmentId") REFERENCES "ClassAssignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Grade" ADD CONSTRAINT "Grade_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Grade" ADD CONSTRAINT "Grade_finalizedBy_fkey" FOREIGN KEY ("finalizedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "Section"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkloadEntry" ADD CONSTRAINT "WorkloadEntry_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkloadEntry" ADD CONSTRAINT "WorkloadEntry_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "Section"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkloadEntry" ADD CONSTRAINT "WorkloadEntry_classAssignmentId_fkey" FOREIGN KEY ("classAssignmentId") REFERENCES "ClassAssignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeacherYearArchive" ADD CONSTRAINT "TeacherYearArchive_schoolYearId_fkey" FOREIGN KEY ("schoolYearId") REFERENCES "SchoolYear"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "YearGradeLock" ADD CONSTRAINT "YearGradeLock_schoolYearId_fkey" FOREIGN KEY ("schoolYearId") REFERENCES "SchoolYear"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TermGradeLock" ADD CONSTRAINT "TermGradeLock_schoolYearId_fkey" FOREIGN KEY ("schoolYearId") REFERENCES "SchoolYear"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SystemSettings" ADD CONSTRAINT "SystemSettings_schoolYearId_fkey" FOREIGN KEY ("schoolYearId") REFERENCES "SchoolYear"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExcelTemplate" ADD CONSTRAINT "ExcelTemplate_uploadedBy_fkey" FOREIGN KEY ("uploadedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AimsScore" ADD CONSTRAINT "AimsScore_classAssignmentId_fkey" FOREIGN KEY ("classAssignmentId") REFERENCES "ClassAssignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AimsScore" ADD CONSTRAINT "AimsScore_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcrSync" ADD CONSTRAINT "EcrSync_classAssignmentId_fkey" FOREIGN KEY ("classAssignmentId") REFERENCES "ClassAssignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RemedialClass" ADD CONSTRAINT "RemedialClass_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "Enrollment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentObservedValue" ADD CONSTRAINT "StudentObservedValue_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GradeEditRequest" ADD CONSTRAINT "GradeEditRequest_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GradeEditRequest" ADD CONSTRAINT "GradeEditRequest_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
