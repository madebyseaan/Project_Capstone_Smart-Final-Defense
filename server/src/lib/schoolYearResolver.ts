/**
 * schoolYearResolver.ts
 *
 * Centralized school year resolution. ALL server code should use this
 * instead of reading SystemSettings.currentSchoolYear directly.
 *
 * Resolution order:
 *   1. SystemSettings.schoolYearId → SchoolYear record (FK, preferred)
 *   2. SystemSettings.currentSchoolYear string → match by label
 *   3. Throw if nothing found (fail loudly — don't silently default)
 *
 * EnrollPro alignment:
 *   SchoolYear.externalId stores the EnrollPro numeric ID.
 *   Use resolveSchoolYearByExternalId() when syncing from EnrollPro.
 *
 * Caches the active SchoolYear for 5 minutes to avoid DB hit on every request.
 */

import { prisma } from './prisma';
import { logger } from './logger';
import { Prisma, AuditAction, AuditSeverity } from '@prisma/client';
import type { SchoolYear } from '@prisma/client';
import { readLiveSnapshot } from './schoolSettingsSnapshot';
import { createAuditLog } from './audit';
import { invalidateGradingModeCache } from './gradingMode';
import { setYearLock } from './gradeLocks';

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

let cachedActiveYear: SchoolYear | null = null;
let cacheCreatedAt: number = 0;

/**
 * Returns the active SchoolYear record. Throws if none found.
 * Use this everywhere instead of `settings?.currentSchoolYear ?? '2026-2027'`.
 */
export async function getActiveSchoolYear(): Promise<SchoolYear> {
  const now = Date.now();
  if (cachedActiveYear && (now - cacheCreatedAt) < CACHE_TTL_MS) {
    return cachedActiveYear;
  }

  const settings = await prisma.systemSettings.findUnique({
    where: { id: 'main' },
    include: { schoolYear: true },
  });

  if (!settings) {
    throw new Error('[SchoolYearResolver] SystemSettings row not found — cannot resolve active school year');
  }

  // Priority 1: FK relation
  if (settings.schoolYear) {
    cachedActiveYear = settings.schoolYear;
    cacheCreatedAt = now;
    return cachedActiveYear;
  }

  // Priority 2: Match by label string
  if (settings.currentSchoolYear) {
    const year = await prisma.schoolYear.findFirst({
      where: { label: settings.currentSchoolYear },
    });
    if (year) {
      cachedActiveYear = year;
      cacheCreatedAt = now;
      logger.info(`[SchoolYearResolver] Resolved by label "${settings.currentSchoolYear}" → ${year.id}`);
      return cachedActiveYear;
    }
  }

  throw new Error(
    `[SchoolYearResolver] No active SchoolYear found. ` +
    `schoolYearId=${settings.schoolYearId}, currentSchoolYear="${settings.currentSchoolYear}". ` +
    `Create a SchoolYear record and link it in SystemSettings.`
  );
}

/**
 * Returns the active school year label string (e.g. "2026-2027").
 * Use this as a drop-in replacement for `settings?.currentSchoolYear ?? '2026-2027'`.
 */
export async function getActiveSchoolYearLabel(): Promise<string> {
  const year = await getActiveSchoolYear();
  return year.label;
}

/**
 * True when the label is the active school year. Forms use this to prefer
 * live learner identity for the current year and the frozen profile snapshot
 * for archived years (EP A10, 2026-12-05 contract).
 */
export async function isActiveSchoolYearLabel(label: string): Promise<boolean> {
  if (!label) return false;
  const active = await getActiveSchoolYear();
  return active.label === label;
}

/**
 * Returns configurable term display labels for the active school year.
 * Labels fall back to "Quarterly 1/2/3" if not set.
 */
export async function getActiveTermLabels(): Promise<{ T1: string; T2: string; T3: string }> {
  const year = await getActiveSchoolYear();
  return {
    T1: year.termLabelT1 || "Term 1",
    T2: year.termLabelT2 || "Term 2",
    T3: year.termLabelT3 || "Term 3",
  };
}

/**
 * Finds a SchoolYear by its EnrollPro external ID.
 * Returns null if not found — caller decides what to do.
 */
export async function findSchoolYearByExternalId(externalId: number): Promise<SchoolYear | null> {
  return prisma.schoolYear.findUnique({ where: { externalId } });
}

/**
 * Ensures a SchoolYear exists for the given EnrollPro data, and links it as active.
 * - Creates the record if it doesn't exist (by externalId or label)
 * - Updates the label/status if changed
 * - Sets SystemSettings.schoolYearId FK to point to it
 * - Invalidates the cache
 */
export async function ensureSchoolYearFromEnrollPro(
  enrollProId: number,
  yearLabel: string,
  opts?: { status?: string },
): Promise<SchoolYear> {
  const status = opts?.status ?? 'ACTIVE';

  // Try by externalId first, then by label
  let year = await prisma.schoolYear.findUnique({ where: { externalId: enrollProId } });
  if (!year) {
    year = await prisma.schoolYear.findUnique({ where: { label: yearLabel } });
  }

  if (year) {
    // Update if label or externalId changed
    const updates: Record<string, unknown> = {};
    if (year.externalId !== enrollProId) updates.externalId = enrollProId;
    if (year.label !== yearLabel) updates.label = yearLabel;
    if (year.status !== status) updates.status = status;
    if (Object.keys(updates).length > 0) {
      year = await prisma.schoolYear.update({ where: { id: year.id }, data: updates });
      logger.info(`[SchoolYearResolver] Updated SchoolYear ${year.id}: ${JSON.stringify(updates)}`);
    }
  } else {
    // Create new — capture snapshot from current live settings (W1: set once at creation)
    year = await prisma.schoolYear.create({
      data: { label: yearLabel, externalId: enrollProId, status, schoolSettingsSnapshot: await readLiveSnapshot() as Prisma.InputJsonValue },
    });
    logger.info(`[SchoolYearResolver] Created SchoolYear ${year.id} (externalId=${enrollProId}, label=${yearLabel})`);
  }

  // Link FK in SystemSettings
  const prevSettings = await prisma.systemSettings.findUnique({
    where: { id: 'main' },
    select: { schoolYearId: true, currentSchoolYear: true },
  });

  await prisma.systemSettings.upsert({
    where: { id: 'main' },
    update: { schoolYearId: year.id, currentSchoolYear: yearLabel },
    create: { id: 'main', schoolYearId: year.id, currentSchoolYear: yearLabel },
  });

  if (prevSettings?.schoolYearId && prevSettings.schoolYearId !== year.id) {
    // A real active-year change was detected. The ATLAS active-year resolution
    // is a separate 5-minute module cache; drop it before any ATLAS step reads
    // it. Fail-soft: the mismatch guard is the backstop.
    try {
      const { invalidateAtlasSchoolYearCache } = await import('./sync/httpClient');
      invalidateAtlasSchoolYearCache();
    } catch (cacheErr: any) {
      logger.warn(
        `[SchoolYearResolver] Could not clear ATLAS year cache: ${cacheErr.message}`,
      );
    }

    let prevYearLabel: string | null = null;
    try {
      const { handleYearChangeRollover } = await import('./rollover');
      const prevYear = await prisma.schoolYear.findUnique({ where: { id: prevSettings.schoolYearId } });
      prevYearLabel = prevYear?.label ?? null;
      if (prevYear) {
        const rollover = await handleYearChangeRollover(prevYear.id, prevYear.label, year.id, yearLabel);
        // A deferred rollover (unfinalized sections) must NOT activate the new
        // year. The settings upsert above already moved the active year, so
        // without this guard the sync proceeds to write next-year sections and
        // enrollments while the outgoing year is still unarchived. Fail closed
        // and leave the previous year usable, exactly like the manual switch.
        if (rollover.action === 'locked_not_archived') {
          await setYearLock(prevYear.id, false, { id: 'system', name: 'School Year Resolver' });
          throw new Error(
            `Rollover blocked: ${prevYear.label} has ${rollover.unfinalizedCount ?? 0} unfinalized section(s). ` +
            `Year locked but NOT archived — finalize EOSY before activating ${yearLabel}.`
          );
        }
      }
    } catch (err: any) {
      logger.error(`[SchoolYearResolver] Rollover handling failed: ${err.message}`);
      // Surface the failure in the audit trail so it can't silently leave the
      // previous year "active" without an explanation (prevents stale dashboards).
      try {
        await createAuditLog(
          AuditAction.CONFIG,
          { id: "system", firstName: "System", lastName: "", role: "ADMIN" },
          `School Year Rollover Blocked: ${prevYearLabel ?? prevSettings.schoolYearId}`,
          "Config",
          `Rollover to ${yearLabel} failed: ${err.message}. Active year reverted to ${prevYearLabel ?? prevSettings.schoolYearId} — fix the blocker and retry on next sync.`,
          undefined,
          AuditSeverity.WARNING
        );
      } catch (auditErr: any) {
        logger.error(`[SchoolYearResolver] Failed to write rollover-failure audit log: ${auditErr.message}`);
      }
      // R0a: revert BOTH the FK and the label so SMART stays fully on the previous
      // year until the blocker is fixed. Prefer the previous SchoolYear's own label
      // (authoritative); an earlier branding upsert may have already overwritten the
      // settings string.
      const revertLabel =
        prevYearLabel ??
        (prevSettings.currentSchoolYear && prevSettings.currentSchoolYear !== yearLabel
          ? prevSettings.currentSchoolYear
          : null);
      try {
        await prisma.systemSettings.updateMany({
          where: { id: 'main', schoolYearId: year.id },
          data: {
            schoolYearId: prevSettings.schoolYearId,
            ...(revertLabel ? { currentSchoolYear: revertLabel } : {}),
          },
        });
        invalidateSchoolYearCache();
        logger.warn(
          `[SchoolYearResolver] Reverted active year (FK + label) to ${revertLabel ?? prevSettings.schoolYearId} for retry on next sync`,
        );
      } catch (revertErr: any) {
        logger.error(`[SchoolYearResolver] Active-year revert also failed: ${revertErr.message}`);
      }
      // R0a: abort the calling sync cycle. Dependent steps (Atlas, branding,
      // prune) must not run while SMART and EnrollPro disagree on the active year.
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  invalidateSchoolYearCache();
  return year;
}

/**
 * Invalidates the cache. Call after writing to SchoolYear or SystemSettings.
 */
export function invalidateSchoolYearCache(): void {
  cachedActiveYear = null;
  cacheCreatedAt = 0;
  invalidateGradingModeCache();
}
