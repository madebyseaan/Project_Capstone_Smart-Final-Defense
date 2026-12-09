# FIX-02 — rollback

`head_sha` = the FIX-02 commit on `main` (printed by `git log -1 --format=%H`; also
in the FIX-02 REPORT).

## Code

```powershell
git revert <head_sha>
```

This reverts the `isPlaceholder` reads/writes, the placeholder helper, the
lifecycle authority change, the prune guard, the form display change, and the
8 list filters. It does not touch the database.

## Schema (only if it must be undone)

Run only after the code revert is deployed (the reverted code never reads the
column):

```sql
DELETE FROM "Enrollment" WHERE "sectionId" IN (SELECT id FROM "Section" WHERE "isPlaceholder" = true);
DELETE FROM "Section" WHERE "isPlaceholder" = true;
ALTER TABLE "Section" DROP COLUMN "isPlaceholder";
```

## Migration bookkeeping

The additive migration is `server/prisma/migrations/20261209090000_section_placeholder`.
After the SQL above:

```powershell
cd server
pnpm exec prisma migrate resolve --rolled-back 20261209090000_section_placeholder
```

If the migration file is also reverted, remove that folder instead.
