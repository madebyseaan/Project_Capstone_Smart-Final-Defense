-- Departure intent: SCHEDULED stores the date only, ACTIVE applies it.
-- Additive and nullable; no grade, lock, or archive data is rewritten.

ALTER TABLE "User"
  ADD COLUMN "departureState" TEXT,
  ADD COLUMN "departureSource" TEXT,
  ADD COLUMN "departureSuccessors" JSONB;
