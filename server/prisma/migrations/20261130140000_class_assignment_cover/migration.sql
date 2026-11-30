-- Temporary cover state from ATLAS `coveredBy` (plan: teacher cover visibility, Phase 1A).
-- Additive + nullable: leaving these in place is safe, and dropping them loses only
-- derived state (never grades, locks, or archives).

ALTER TABLE "ClassAssignment"
  ADD COLUMN "coverTeacherId" TEXT,
  ADD COLUMN "coverFrom" TIMESTAMP(3),
  ADD COLUMN "coverUntil" TIMESTAMP(3),
  ADD COLUMN "coverSource" TEXT,
  ADD COLUMN "coverSyncedAt" TIMESTAMP(3);

CREATE INDEX "ClassAssignment_coverTeacherId_idx" ON "ClassAssignment"("coverTeacherId");

ALTER TABLE "ClassAssignment"
  ADD CONSTRAINT "ClassAssignment_coverTeacherId_fkey"
  FOREIGN KEY ("coverTeacherId") REFERENCES "Teacher"("id") ON DELETE SET NULL ON UPDATE CASCADE;
