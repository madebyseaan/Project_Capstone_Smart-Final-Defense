-- AIMS identity alignment (Batch C)
-- Additive, nullable. No backfill: new syncs fill these; old rows remain valid.

ALTER TABLE "Student" ADD COLUMN "aimsUserId" TEXT;

CREATE UNIQUE INDEX "Student_aimsUserId_key" ON "Student"("aimsUserId");

ALTER TABLE "AimsScore" ADD COLUMN "submissionId" TEXT;

CREATE INDEX "AimsScore_submissionId_idx" ON "AimsScore"("submissionId");
