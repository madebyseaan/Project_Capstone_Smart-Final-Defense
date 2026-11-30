-- Cover attribution: who last wrote a score row, and a history of cover periods
-- so the owner can see what a substitute recorded after the cover ends.

ALTER TABLE "Grade" ADD COLUMN "lastEditedByUserId" TEXT;

CREATE TABLE "ClassCoverPeriod" (
    "id" TEXT NOT NULL,
    "classAssignmentId" TEXT NOT NULL,
    "teacherId" TEXT NOT NULL,
    "from" TIMESTAMP(3),
    "until" TIMESTAMP(3),
    "source" TEXT NOT NULL DEFAULT 'ATLAS',
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "ClassCoverPeriod_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ClassCoverPeriod_classAssignmentId_idx" ON "ClassCoverPeriod"("classAssignmentId");
CREATE INDEX "ClassCoverPeriod_teacherId_idx" ON "ClassCoverPeriod"("teacherId");

ALTER TABLE "ClassCoverPeriod" ADD CONSTRAINT "ClassCoverPeriod_classAssignmentId_fkey" FOREIGN KEY ("classAssignmentId") REFERENCES "ClassAssignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClassCoverPeriod" ADD CONSTRAINT "ClassCoverPeriod_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Grade" ADD CONSTRAINT "Grade_lastEditedByUserId_fkey" FOREIGN KEY ("lastEditedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
