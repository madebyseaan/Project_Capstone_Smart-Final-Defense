-- Subject classification & versioned grading profiles (plan §4.1 / B1).
-- Additive only: no column is dropped, renamed, or narrowed.
-- Subject.gradingProfileKey intentionally has no FK — profiles are unique per
-- school year while the subject key is global; the effective profile is
-- resolved at runtime by (key, schoolYear).

-- CreateEnum
CREATE TYPE "ClassificationSource" AS ENUM ('ATLAS', 'INFERRED', 'ADMIN');

-- AlterTable
ALTER TABLE "ClassAssignment" ADD COLUMN     "gradingProfileKey" TEXT;

-- AlterTable
ALTER TABLE "Subject" ADD COLUMN     "atlasClassification" JSONB,
ADD COLUMN     "classificationSource" "ClassificationSource" NOT NULL DEFAULT 'INFERRED',
ADD COLUMN     "classificationSyncedAt" TIMESTAMP(3),
ADD COLUMN     "classificationUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "componentOf" TEXT,
ADD COLUMN     "declaredGradingProfileKey" TEXT,
ADD COLUMN     "displayOrder" INTEGER,
ADD COLUMN     "effectiveFrom" TEXT,
ADD COLUMN     "gradingProfileKey" TEXT,
ADD COLUMN     "isCoreCurriculum" BOOLEAN,
ADD COLUMN     "learningAreaCode" TEXT,
ADD COLUMN     "learningAreaLabel" TEXT,
ADD COLUMN     "needsReview" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "needsReviewReason" TEXT,
ADD COLUMN     "programCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "retiredAt" TIMESTAMP(3),
ADD COLUMN     "retiredReason" TEXT;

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

-- CreateIndex
CREATE INDEX "GradingProfile_schoolYear_idx" ON "GradingProfile"("schoolYear");

-- CreateIndex
CREATE UNIQUE INDEX "GradingProfile_key_schoolYear_key" ON "GradingProfile"("key", "schoolYear");
