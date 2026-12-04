-- Advisory hand-over provenance for the current adviser.
ALTER TABLE "Section" ADD COLUMN "adviserInheritedFromName" TEXT;
ALTER TABLE "Section" ADD COLUMN "adviserInheritedFromEmployeeId" TEXT;
ALTER TABLE "Section" ADD COLUMN "adviserInheritedAt" TIMESTAMP(3);
