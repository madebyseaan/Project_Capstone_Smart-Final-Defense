-- Teacher departure: explicit resignation/retirement with an effective date.
-- Additive and nullable; no grade, lock, or archive data is rewritten.

ALTER TABLE "User"
  ADD COLUMN "departureEffectiveAt" TIMESTAMP(3),
  ADD COLUMN "departureReason" TEXT,
  ADD COLUMN "departureRecordedBy" TEXT,
  ADD COLUMN "departureRecordedAt" TIMESTAMP(3);

ALTER TABLE "ClassAssignment"
  ADD COLUMN "departureEffectiveAt" TIMESTAMP(3),
  ADD COLUMN "departureTerm" TEXT;
