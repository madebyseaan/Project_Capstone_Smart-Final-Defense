-- Audit-of-audit actions.
-- Additive only: existing AuditLog rows and actions are untouched. The new
-- values are not used in this migration; the application deploy is separate.

ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'VIEW';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'EXPORT';
