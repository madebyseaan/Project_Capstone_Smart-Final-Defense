-- FIX-05a: registrar-recorded exit reason + effective date (additive).
ALTER TABLE "Enrollment" ADD COLUMN "exitReason" TEXT;
ALTER TABLE "Enrollment" ADD COLUMN "exitEffectiveDate" DATE;
