-- FIX-02: hidden placeholder section for terminal learners EnrollPro never sectioned.
-- Additive only: one boolean column with a default, no backfill, no key changes.
ALTER TABLE "Section" ADD COLUMN "isPlaceholder" BOOLEAN NOT NULL DEFAULT false;
