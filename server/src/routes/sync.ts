import { Router, Response } from 'express';
import { authenticateToken, authorizeRoles, AuthRequest } from '../middleware/auth';
import {
  runUnifiedSync,
  getUnifiedSyncStatus,
  isUnifiedSyncRunning,
  getLastUnifiedSyncResult,
  triggerImmediateSync,
  checkCriticalDependencies,
} from '../lib/syncCoordinator';
import { runAtlasSync } from '../lib/atlasSync';
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import { getAtlasBaseUrl, getEnrollProBaseUrl } from '../config/services';

const router = Router();

function requireAdmin(req: AuthRequest, res: Response, next: () => void): void {
  if (!req.user || req.user.role !== 'ADMIN') {
    res.status(403).json({ message: 'Access denied. Admin only.' });
    return;
  }

  next();
}

// POST /api/sync/all — Full unified sync (EnrollPro → Atlas → Branding)
router.post('/all', authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (isUnifiedSyncRunning()) {
      res.json({ message: 'Sync already in progress', running: true });
      return;
    }
    const result = await runUnifiedSync({ source: 'admin-manual', forceBranding: true });
    res.json({ message: 'Full sync complete', result });
  } catch (error: any) {
    logger.error("Full sync failed:", error);
    res.status(500).json({ message: 'Sync failed' });
  }
});

// GET /api/sync/status — Comprehensive sync status
router.get('/status', authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const [studentCount, enrollmentCount, sectionCount, assignmentCount] = await Promise.all([
      prisma.student.count(),
      prisma.enrollment.count(),
      prisma.section.count(),
      prisma.classAssignment.count(),
    ]);

    res.json({
      syncStatus: getUnifiedSyncStatus(),
      liveCounts: { studentCount, enrollmentCount, sectionCount, assignmentCount },
      sources: {
        enrollpro: getEnrollProBaseUrl(),
        atlas: getAtlasBaseUrl(),
      },
    });
  } catch (error: any) {
    logger.error("Error fetching sync status:", error);
    res.status(500).json({ message: 'Failed to fetch status' });
  }
});

// POST /api/sync/atlas — Sync class assignments from Atlas only
router.post('/atlas', authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    // Fail-closed: Atlas ownership resolution depends on EnrollPro sections.
    // Running Atlas while EnrollPro is offline caused the 2026-09-10 incident.
    const deps = await checkCriticalDependencies();
    if (!deps.enrollpro.online) {
      res.status(503).json({
        message: 'Atlas sync skipped — EnrollPro offline (fail-closed)',
        result: null,
        dependencies: deps,
      });
      return;
    }
    const result = await runAtlasSync();
    res.json({ message: 'Atlas sync complete', result });
  } catch (error: any) {
    logger.error("Atlas sync failed:", error);
    res.status(500).json({ message: 'Atlas sync failed' });
  }
});

export default router;