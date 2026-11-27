import { prisma } from './prisma';
import { logger } from './logger';
import { getSyncCircuitBreakerStatus, getUnifiedSyncStatus } from './syncCoordinator';
import { getAtlasTeachingLoadHealth } from './atlasSync';
import { getAimsBaseUrl, getAtlasBaseUrl, getEnrollProBaseUrl } from '../config/services';

export interface ExternalHealthCheck {
  name: string;
  url: string;
  online: boolean;
  httpStatus: number | null;
  latencyMs: number;
  status: 'HEALTHY' | 'DEGRADED' | 'DOWN';
  error?: string;
}

function buildUrl(base: string, path: string): string {
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

function evaluateStatus(online: boolean, httpStatus: number | null): ExternalHealthCheck['status'] {
  if (!online) return 'DOWN';
  if (httpStatus && httpStatus >= 200 && httpStatus < 300) return 'HEALTHY';
  return 'DEGRADED';
}

async function pingUrl(name: string, url: string, headers?: Record<string, string>): Promise<ExternalHealthCheck> {
  const started = Date.now();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(12000), headers });
    const status = evaluateStatus(response.ok, response.status);
    return {
      name,
      url,
      online: response.ok,
      httpStatus: response.status,
      latencyMs: Date.now() - started,
      status,
      ...(response.ok ? {} : { error: `HTTP ${response.status}` }),
    };
  } catch (error) {
    return {
      name,
      url,
      online: false,
      httpStatus: null,
      latencyMs: Date.now() - started,
      status: 'DOWN',
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

export async function getSystemHealthSnapshot() {
  const startedAt = Date.now();

  const dbStartedAt = Date.now();
  let dbOnline = false;
  let dbError: string | null = null;
  try {
    await prisma.$queryRawUnsafe('SELECT 1');
    dbOnline = true;
  } catch (error) {
    dbOnline = false;
    dbError = error instanceof Error ? error.message : 'Unknown DB error';
  }
  const dbLatencyMs = Date.now() - dbStartedAt;

  const epHeaders = process.env.ENROLLPRO_INTEGRATION_KEY
    ? { 'X-Integration-Key': process.env.ENROLLPRO_INTEGRATION_KEY }
    : undefined;
  const enrollProBase = getEnrollProBaseUrl();
  const atlasBase = getAtlasBaseUrl();
  const aimsBase = getAimsBaseUrl();
  const aimsHealth: Promise<ExternalHealthCheck> = aimsBase
    ? pingUrl('AIMS', buildUrl(aimsBase, '/health'))
    : Promise.resolve({
        name: 'AIMS',
        url: '',
        online: false,
        httpStatus: null,
        latencyMs: 0,
        status: 'DOWN',
        error: 'AIMS not configured',
      });
  const [enrollpro, atlas, aims, recentHistory] = await Promise.all([
    pingUrl('EnrollPro', buildUrl(enrollProBase, '/integration/v1/health'), epHeaders),
    pingUrl('Atlas', buildUrl(atlasBase, '/health')),
    aimsHealth,
    prisma.syncHistory.findMany({
      take: 20,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        source: true,
        status: true,
        durationMs: true,
        startedAt: true,
        completedAt: true,
        error: true,
        createdAt: true,
      },
    }),
  ]);

  const external = { enrollpro, atlas, aims };
  const atlasTeachingLoad = getAtlasTeachingLoadHealth();
  const externalAllOnline = enrollpro.online && atlas.online && aims.online;
  // ATLAS can be reachable while its teaching-load pipeline fails (the live
  // 2026-09-17 incident). Surface that as DEGRADED even though /health is green.
  const teachingLoadUnhealthy = atlasTeachingLoad.lastCheckedAt != null
    && atlasTeachingLoad.state !== 'POPULATED'
    && atlasTeachingLoad.state !== 'EMPTY';
  const overall = !dbOnline
    ? 'DOWN'
    : externalAllOnline && !teachingLoadUnhealthy
      ? 'HEALTHY'
      : 'DEGRADED';

  const memory = process.memoryUsage();

  return {
    status: overall,
    timestamp: new Date().toISOString(),
    responseTimeMs: Date.now() - startedAt,
    local: {
      uptimeSeconds: Math.floor(process.uptime()),
      memory: {
        rss: memory.rss,
        heapTotal: memory.heapTotal,
        heapUsed: memory.heapUsed,
        external: memory.external,
      },
      database: {
        online: dbOnline,
        latencyMs: dbLatencyMs,
        ...(dbError ? { error: dbError } : {}),
      },
    },
    external,
    sync: {
      coordinator: getUnifiedSyncStatus(),
      circuitBreaker: getSyncCircuitBreakerStatus(),
      atlasTeachingLoad,
      recentHistory,
    },
  };
}
