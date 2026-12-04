-- ATLAS signed schedule-event feed cursor (one row per school/year/term).
-- Additive only; no schedule, grade, or lock data is rewritten.

CREATE TABLE "AtlasScheduleFeedCursor" (
    "id" TEXT NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "schoolYearId" INTEGER NOT NULL,
    "termIndex" INTEGER NOT NULL,
    "cursor" TEXT NOT NULL DEFAULT '0',
    "seenEventIds" JSONB,
    "lastDraftMarker" TEXT,
    "lastEventAt" TIMESTAMP(3),
    "lastPolledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AtlasScheduleFeedCursor_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AtlasScheduleFeedCursor_schoolId_schoolYearId_termIndex_key"
    ON "AtlasScheduleFeedCursor"("schoolId", "schoolYearId", "termIndex");
