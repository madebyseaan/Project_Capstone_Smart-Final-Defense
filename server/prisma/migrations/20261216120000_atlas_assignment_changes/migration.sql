-- FIX-07b: ATLAS teaching-load change history (read-only history tables).
-- Additive only; no ownership/grade/enrollment/schedule/cover data is rewritten.

CREATE TABLE "AtlasAssignmentChange" (
    "id" TEXT NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "schoolYearId" INTEGER NOT NULL,
    "atlasChangeId" INTEGER NOT NULL,
    "schoolYearLabel" TEXT NOT NULL,
    "subjectCode" TEXT NOT NULL,
    "subjectId" TEXT,
    "sectionExternalId" INTEGER,
    "sectionId" TEXT,
    "previousFacultyId" TEXT,
    "facultyId" TEXT,
    "previousAtlasId" INTEGER,
    "facultyAtlasId" INTEGER,
    "reason" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL,
    "changedBy" TEXT,
    "changedByName" TEXT,
    "batchKey" TEXT,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "discrepancy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AtlasAssignmentChange_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AtlasAssignmentChangeCursor" (
    "id" TEXT NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "schoolYearId" INTEGER NOT NULL,
    "cursor" TEXT NOT NULL DEFAULT '0',
    "lastChangeAt" TIMESTAMP(3),
    "lastPolledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AtlasAssignmentChangeCursor_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AtlasAssignmentChange_schoolId_schoolYearId_atlasChangeId_key"
    ON "AtlasAssignmentChange"("schoolId", "schoolYearId", "atlasChangeId");

CREATE INDEX "AtlasAssignmentChange_schoolYearLabel_changedAt_idx"
    ON "AtlasAssignmentChange"("schoolYearLabel", "changedAt");

CREATE INDEX "AtlasAssignmentChange_sectionId_idx"
    ON "AtlasAssignmentChange"("sectionId");

CREATE INDEX "AtlasAssignmentChange_facultyId_idx"
    ON "AtlasAssignmentChange"("facultyId");

CREATE UNIQUE INDEX "AtlasAssignmentChangeCursor_schoolId_schoolYearId_key"
    ON "AtlasAssignmentChangeCursor"("schoolId", "schoolYearId");
