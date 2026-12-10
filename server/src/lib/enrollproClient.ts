/**
 * enrollproClient.ts
 *
 * Read-only client for the EnrollPro API.
 * NEVER writes to EnrollPro — read-only per system policy.
 *
 * Primary Integration: EnrollPro Partner Integration v1 (/api/integration/v1/...)
 * Public, read-only feeds designed for companion systems (SMART, ATLAS, AIMS).
 *
 * Auth (Staff/Teacher Verification only):
 *   POST /api/auth/login  { accountName, password }  →  { token, user }
 */

import https from 'https';
import http from 'http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { logger } from './logger';
import { reportExternalSuccess, reportExternalFailure, getExternalState } from './externalState';
import { getActiveSchoolYearLabel, getActiveSchoolYear } from './schoolYearResolver';
import { prisma } from './prisma';
import { getEnrollProSchoolYearId } from '../config/schoolEnv';
import { getEnrollProBaseUrl } from '../config/services';
import {
  classifyEnrollProAuthError,
  type EnrollProAuthErrorClass,
} from './enrollproAuthErrors';

export { classifyEnrollProAuthError };
export type { EnrollProAuthErrorClass };

// Cached EnrollPro credentials from DB (re-fetched periodically)
let _cachedCredentials: {
  url: string;
  accountName: string;
  password: string;
  integrationKey: string;
} | null = null;
let _credentialsFetchedAt = 0;
const CREDENTIALS_TTL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Get EnrollPro credentials from DB first, falling back to env vars.
 * This allows admins to update credentials via UI without server restart.
 */
async function getEnrollProCredentials(): Promise<{
  url: string;
  accountName: string;
  password: string;
  integrationKey: string;
}> {
  const now = Date.now();
  if (_cachedCredentials && now - _credentialsFetchedAt < CREDENTIALS_TTL_MS) {
    return _cachedCredentials;
  }

  try {
    const settings = await prisma.systemSettings.findUnique({ where: { id: 'main' } });
    if (settings) {
      _cachedCredentials = {
        url: settings.enrollproUrl || getEnrollProBaseUrl(),
        accountName: settings.enrollproAccountName || process.env.ENROLLPRO_ACCOUNT_NAME || '',
        password: settings.enrollproPassword || process.env.ENROLLPRO_PASSWORD || '',
        integrationKey: settings.enrollproIntegrationKey || process.env.ENROLLPRO_INTEGRATION_KEY || '',
      };
      _credentialsFetchedAt = now;
      return _cachedCredentials;
    }
  } catch (err: any) {
    logger.warn(`[EnrollProClient] Failed to load credentials from DB: ${err.message}. Using env vars.`);
  }

  // Fallback to env vars
  _cachedCredentials = {
    url: getEnrollProBaseUrl(),
    accountName: process.env.ENROLLPRO_ACCOUNT_NAME || '',
    password: process.env.ENROLLPRO_PASSWORD || '',
    integrationKey: process.env.ENROLLPRO_INTEGRATION_KEY || '',
  };
  _credentialsFetchedAt = now;
  return _cachedCredentials;
}

/** Force credential refresh on next call (call after admin updates credentials) */
export function invalidateEnrollProCredentials(): void {
  _cachedCredentials = null;
  _credentialsFetchedAt = 0;
}

function getEnrollProBaseSync(): string {
  const base = getEnrollProBaseUrl();
  return base.replace(/\/$/, '');
}

async function getEnrollProBase(): Promise<string> {
  const creds = await getEnrollProCredentials();
  return creds.url.replace(/\/$/, '');
}

/**
 * Public accessor for the effective EnrollPro API base URL
 * (DB-configured first, env fallback). Used by the SSO client.
 */
export async function getEnrollProEffectiveBaseUrl(): Promise<string> {
  return getEnrollProBase();
}

// Cached admin token (re-fetched when expired)
let _cachedToken: string | null = null;
let _tokenFetchedAt = 0;
const TOKEN_TTL_MS = 25 * 60 * 1000; // 25 minutes

// ---------------------------------------------------------------------------
// Request-path fast-fail vs background sync timeout
// ---------------------------------------------------------------------------
// Request-path calls fail fast (default 3s) so a hung EnrollPro cannot stall
// page loads. Background sync wraps its steps in runWithSyncTimeout() to keep
// the longer 20s budget for bulk pagination.

// 3s was too tight: EnrollPro's integration feed regularly answers in 1–4s
// over Tailscale, so healthy-but-slow calls were being reported as outages.
const REQUEST_TIMEOUT_MS = parseInt(process.env.EP_REQUEST_TIMEOUT_MS ?? '8000', 10);
const SYNC_TIMEOUT_MS = parseInt(process.env.EP_SYNC_TIMEOUT_MS ?? '20000', 10);
const BREAKER_COOLDOWN_MS = parseInt(process.env.EP_BREAKER_COOLDOWN_MS ?? '60000', 10);
const HEALTH_PROBE_TIMEOUT_MS = parseInt(process.env.EP_HEALTH_PROBE_TIMEOUT_MS ?? '10000', 10);

const fetchScope = new AsyncLocalStorage<{ timeoutMs: number }>();

// Request-path breaker: once a connectivity failure is observed, request-path
// calls fail instantly for the cooldown window instead of re-dialing a hung
// server (each dial costs the full timeout). Background sync bypasses it.
let epDownUntil = 0;
let healthProbeInFlight: Promise<boolean> | null = null;

function isConnectivityFailure(err: any): boolean {
  const msg = String(err?.message ?? '');
  const code = err?.code;
  return (
    msg.startsWith('Timeout fetching') ||
    msg.includes('socket hang up') ||
    ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'EPIPE'].includes(code)
  );
}

async function probeEnrollProHealth(): Promise<boolean> {
  try {
    const headers = await getIntegrationHeaders();
    await performFetchJSON(
      `${await getEnrollProBase()}/integration/v1/health`,
      { headers },
      HEALTH_PROBE_TIMEOUT_MS,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * A single slow/heavy endpoint timing out does not mean EnrollPro is down.
 * Confirm with the lightweight health probe before opening the breaker.
 */
function confirmEnrollProReachable(): Promise<boolean> {
  if (!healthProbeInFlight) {
    healthProbeInFlight = probeEnrollProHealth().finally(() => {
      healthProbeInFlight = null;
    });
  }
  return healthProbeInFlight;
}

/** Run background sync work with the long sync timeout instead of the fast-fail default. */
export function runWithSyncTimeout<T>(fn: () => Promise<T>): Promise<T> {
  return fetchScope.run({ timeoutMs: SYNC_TIMEOUT_MS }, fn);
}

// ---------------------------------------------------------------------------
// HTTP helper
// ---------------------------------------------------------------------------

function performFetchJSON(
  url: string,
  options: { method?: string; body?: string; headers?: Record<string, string> } | undefined,
  timeoutMs: number
): Promise<any> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const lib = parsed.protocol === 'https:' ? https : http;
    const bodyBuf = options?.body ? Buffer.from(options.body) : undefined;
    const reqOptions: Record<string, any> = {
      hostname: parsed.hostname,
      port: parsed.port ? parseInt(parsed.port) : parsed.protocol === 'https:' ? 443 : 80,
      path: parsed.pathname + parsed.search,
      method: options?.method ?? 'GET',
      // Allow Tailscale .ts.net certs (managed by Tailscale CA)
      rejectUnauthorized: false,
      headers: {
        'Content-Type': 'application/json',
        ...(bodyBuf ? { 'Content-Length': String(bodyBuf.length) } : {}),
        ...(options?.headers ?? {}),
      },
    };
    const req = (lib as any).request(reqOptions, (res: any) => {
      let body = '';
      res.on('data', (c: any) => (body += c));
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`HTTP ${res.statusCode} from ${url}: ${body.slice(0, 300)}`));
          return;
        }
        try {
          resolve(JSON.parse(body));
        } catch {
          resolve(body);
        }
      });
    });
    req.on('error', (err: Error) => reject(err));
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Timeout fetching ${url}`));
    });
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function fetchJSON(
  url: string,
  options?: { method?: string; body?: string; headers?: Record<string, string> },
  explicitTimeoutMs?: number
): Promise<any> {
  const scopeTimeout = fetchScope.getStore()?.timeoutMs;
  const timeoutMs = explicitTimeoutMs ?? scopeTimeout ?? REQUEST_TIMEOUT_MS;

  // Request-path breaker: fail instantly while EnrollPro is marked unreachable.
  if (scopeTimeout == null && Date.now() < epDownUntil) {
    return Promise.reject(new Error(`EnrollPro is marked unreachable — fast-failing request-path call to ${url}`));
  }

  return performFetchJSON(url, options, timeoutMs).then(
    (value) => {
      // Any successful call — request path or background sync — proves the
      // service is reachable, so clear a stale outage flag.
      if (epDownUntil !== 0 || getExternalState('enrollpro').status === 'down') {
        epDownUntil = 0;
        reportExternalSuccess('enrollpro');
      }
      return value;
    },
    (err) => {
      if (isConnectivityFailure(err)) {
        // Suppress re-dials while the confirming health probe runs.
        epDownUntil = Date.now() + HEALTH_PROBE_TIMEOUT_MS + 500;
        void confirmEnrollProReachable().then((reachable) => {
          if (reachable) {
            epDownUntil = 0;
            reportExternalSuccess('enrollpro');
          } else {
            reportExternalFailure('enrollpro', err);
            epDownUntil = Date.now() + BREAKER_COOLDOWN_MS;
          }
        });
      }
      throw err;
    },
  );
}

// ---------------------------------------------------------------------------
// Auth — admin token (cached)
// ---------------------------------------------------------------------------

async function getAdminToken(): Promise<string> {
  const now = Date.now();
  if (_cachedToken && now - _tokenFetchedAt < TOKEN_TTL_MS) {
    return _cachedToken;
  }

  const creds = await getEnrollProCredentials();
  const accountName = creds.accountName;
  const password = creds.password;
  if (!accountName || !password) {
    throw new Error('ENROLLPRO_ACCOUNT_NAME / ENROLLPRO_PASSWORD not set — configure in Admin > System Settings or .env');
  }

  const result = await fetchJSON(`${await getEnrollProBase()}/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ accountName, password }),
  });

  if (!result?.token) {
    throw new Error(`EnrollPro login failed: ${JSON.stringify(result).slice(0, 200)}`);
  }

  _cachedToken = result.token as string;
  _tokenFetchedAt = now;
  return _cachedToken;
}

/** Force token refresh on next call (call after auth errors) */
export function invalidateEnrollProToken(token?: string): void {
  _cachedToken = null;
  _tokenFetchedAt = 0;
  // Also invalidate credentials in case they were updated
  invalidateEnrollProCredentials();
}

// ---------------------------------------------------------------------------
// Teachers
// ---------------------------------------------------------------------------

export interface GetEnrollProTeachersOptions {
  /** Include separated/inactive personnel and their service status (EnrollPro 2026-12-05). */
  includeInactive?: boolean;
}

export function mapFacultyToTeacher(f: IntegrationV1Faculty): EnrollProTeacher {
  const employeeId = String(f.employeeId ?? '').trim();
  return {
    id: f.teacherId,
    employeeId,
    firstName: f.firstName ?? '',
    lastName: f.lastName ?? '',
    middleName: f.middleName,
    email: f.email || '',
    contactNumber: f.contactNumber,
    specialization: f.specialization,
    isActive: f.isActive !== false,
    subjects: [],
    serviceStatus: f.serviceStatus ?? null,
    serviceReason: f.serviceReason ?? null,
    serviceEffectiveDate: f.serviceEffectiveDate ?? null,
    serviceStatusSource: f.serviceStatusSource ?? null,
    serviceUntilDate: f.serviceUntilDate ?? null,
    serviceRemarks: f.serviceRemarks ?? null,
    serviceEvidencePaths: f.serviceEvidencePaths ?? [],
    serviceStatusChangedAt: f.serviceStatusChangedAt ?? null,
    portalActive: f.portalActive,
  };
}

/**
 * Overlays one faculty-feed row onto a teacher row already returned by the
 * internal `/teachers` route. The feed is the service-status authority; a
 * field the feed omits keeps the current value, and evidence defaults to `[]`.
 * This includes the live on-leave window (start/end/reason/documents) and must
 * not be cached across school years — leave dates change.
 */
export function applyFacultyServiceFields(
  existing: EnrollProTeacher,
  row: IntegrationV1Faculty,
): EnrollProTeacher {
  existing.serviceStatus = row.serviceStatus ?? existing.serviceStatus ?? null;
  existing.serviceReason = row.serviceReason ?? existing.serviceReason ?? null;
  existing.serviceEffectiveDate = row.serviceEffectiveDate ?? existing.serviceEffectiveDate ?? null;
  existing.serviceStatusSource = row.serviceStatusSource ?? existing.serviceStatusSource ?? null;
  existing.serviceUntilDate = row.serviceUntilDate ?? existing.serviceUntilDate ?? null;
  existing.serviceRemarks = row.serviceRemarks ?? existing.serviceRemarks ?? null;
  existing.serviceEvidencePaths = row.serviceEvidencePaths ?? existing.serviceEvidencePaths ?? [];
  existing.serviceStatusChangedAt =
    row.serviceStatusChangedAt ?? existing.serviceStatusChangedAt ?? null;
  existing.portalActive = row.portalActive ?? existing.portalActive;
  // The faculty feed is the service-status authority.
  existing.isActive = row.isActive !== false;
  return existing;
}

/**
 * Returns all teachers from EnrollPro.
 * Attempts the internal route with an admin token, falling back to Partner
 * Integration v1. When `includeInactive` is true, the v1 faculty feed is merged
 * in so `serviceStatus` / `serviceReason` are present for every row.
 */
export async function getEnrollProTeachers(
  options: GetEnrollProTeachersOptions = {},
): Promise<EnrollProTeacher[]> {
  const includeInactive = options.includeInactive === true;

  let faculty: IntegrationV1Faculty[] | null = null;
  if (includeInactive) {
    try {
      faculty = await getAllIntegrationV1Faculty(undefined, true);
    } catch (err: any) {
      logger.warn(`[EnrollProClient] Inactive faculty fetch failed: ${err.message}`);
    }
  }

  try {
    const token = await getAdminToken();
    const result = await fetchJSON(`${await getEnrollProBase()}/teachers`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const teachers = ((result?.teachers ?? []) as EnrollProTeacher[]).map((t) => ({ ...t }));

    if (faculty && faculty.length > 0) {
      const byEmployeeId = new Map(
        teachers
          .filter((t) => t.employeeId)
          .map((t) => [String(t.employeeId).trim(), t]),
      );
      for (const row of faculty) {
        const employeeId = String(row.employeeId ?? '').trim();
        if (!employeeId) continue;
        const existing = byEmployeeId.get(employeeId);
        if (existing) {
          applyFacultyServiceFields(existing, row);
        } else {
          teachers.push(mapFacultyToTeacher(row));
        }
      }
    }

    return teachers;
  } catch {
    // Fallback to Partner Integration v1 faculty feed.
    const fallback = faculty ?? await getAllIntegrationV1Faculty(undefined, includeInactive);
    return fallback.map(mapFacultyToTeacher);
  }
}

/**
 * @deprecated Use getEnrollProTeachers() instead.
 * Kept for backward compatibility. Returns teachers mapped to the old EnrollProFaculty shape.
 */
export async function getEnrollProFaculty(): Promise<EnrollProFaculty[]> {
  const teachers = await getEnrollProTeachers();
  return teachers.map((t) => ({
    teacherId: t.id,
    employeeId: t.employeeId,
    email: t.email,
    firstName: t.firstName,
    lastName: t.lastName,
    middleName: t.middleName,
    fullName: `${t.lastName}, ${t.firstName}${t.middleName ? ' ' + t.middleName[0] + '.' : ''}`,
    isActive: t.isActive,
    isClassAdviser: t.designationTitle?.toLowerCase().includes('adviser') ?? false,
    advisorySectionId: null,
    advisorySectionName: null,
    advisorySectionGradeLevelId: null,
    advisorySectionGradeLevelName: null,
    schoolId: 0,
    schoolYearId: 0,
    schoolYearLabel: '',
  }));
}

/**
 * Finds an EnrollPro teacher by their employee ID (e.g. "3179586").
 */
export async function findEnrollProTeacherByEmployeeId(
  employeeId: string
): Promise<EnrollProTeacher | undefined> {
  const all = await getEnrollProTeachers();
  return all.find((t) => t.employeeId === employeeId);
}

/**
 * @deprecated Use findEnrollProTeacherByEmployeeId() instead.
 * Attempts to find a faculty record by email.
 */
export async function findEnrollProFacultyByEmail(
  email: string
): Promise<EnrollProFaculty | undefined> {
  const all = await getEnrollProFaculty();
  return all.find((f) => f.email?.toLowerCase() === email.toLowerCase());
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

/**
 * Returns all sections from EnrollPro.
 */
export async function getEnrollProSections(): Promise<EnrollProSectionWithGradeLevel[]> {
  try {
    const token = await getAdminToken();
    const result = await fetchJSON(`${await getEnrollProBase()}/sections`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const gradeLevels: any[] = result?.gradeLevels ?? [];
    return gradeLevels.flatMap((gl) =>
      (gl.sections ?? []).map((s: any) => ({
        id: s.id,
        name: s.name,
        sortOrder: s.sortOrder,
        maxCapacity: s.maxCapacity,
        programType: s.programType,
        isHomogeneous: s.isHomogeneous,
        enrolledCount: s.enrolledCount ?? 0,
        advisingTeacher: s.advisingTeacher ?? null,
        gradeLevelId: gl.gradeLevelId,
        gradeLevelName: gl.gradeLevelName,
        displayOrder: gl.displayOrder,
      }))
    );
  } catch {
    const sections = await getAllIntegrationV1Sections();
    return sections.map((s: any) => ({
      id: s.id,
      name: s.name,
      sortOrder: 0,
      maxCapacity: s.capacity ?? s.maxCapacity ?? 40,
      programType: s.programType ?? 'REGULAR',
      isHomogeneous: false,
      enrolledCount: s.enrolledCount ?? s.learnerCount ?? 0,
      advisingTeacher: s.adviser ?? s.advisingTeacher ?? null,
      gradeLevelId: s.gradeLevel?.id ?? 0,
      gradeLevelName: s.gradeLevel?.name ?? 'Grade',
      displayOrder: 0,
    }));
  }
}

// ---------------------------------------------------------------------------
// Students
// ---------------------------------------------------------------------------

/**
 * Returns students for a specific section and school year.
 */
export async function getEnrollProSectionStudents(
  sectionId: number,
  schoolYearId: number
): Promise<EnrollProStudent[]> {
  try {
    const token = await getAdminToken();
    const url = `${await getEnrollProBase()}/students?sectionId=${sectionId}&schoolYearId=${schoolYearId}&limit=200`;
    const result = await fetchJSON(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return (result?.students ?? []) as EnrollProStudent[];
  } catch (err: any) {
    logger.warn(`[EnrollProClient] /students endpoint failed for sectionId=${sectionId}: ${err.message}. Falling back to Integration v1.`);
    const learners = await getAllIntegrationV1SectionLearners(sectionId);
    return learners.map((l: any) => {
      const student = l.learner ?? l;
      return {
        id: student.id ?? 0,
        lrn: student.lrn ?? '',
        fullName: `${student.lastName ?? ''}, ${student.firstName ?? ''}`,
        firstName: student.firstName ?? '',
        lastName: student.lastName ?? '',
        middleName: student.middleName,
        sex: student.sex ?? 'MALE',
        birthDate: student.birthdate,
      };
    });
  }
}

/**
 * Returns the COMPLETE learner profile from EnrollPro by ID.
 * This endpoint includes religion, motherTongue, barangay, parents, etc.
 * that are excluded from the DPA-minimized Integration v1 feeds.
 */
export async function getEnrollProStudentDetail(epStudentId: number): Promise<EnrollProStudent | null> {
  try {
    const token = await getAdminToken();
    const result = await fetchJSON(`${await getEnrollProBase()}/students/${epStudentId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    // EnrollPro wraps response as { student: {...}, historicalGrades: [...] }
    const raw = result?.student ?? result;
    return (raw ?? null) as EnrollProStudent | null;
  } catch (err: any) {
    logger.debug(`[EnrollProClient] /students/${epStudentId} failed: ${err.message}`);
    return null;
  }
}

/**
 * Returns enrolled learners for a section using the public integration v1 endpoint.
 * GET /api/integration/v1/sections/:sectionId/learners
 */
export async function getEnrollProSectionRoster(
  sectionId: number,
): Promise<any[]> {
  return getAllIntegrationV1SectionLearners(sectionId);
}

/**
 * Returns all students for a school year (paginated).
 */
export async function getEnrollProLearners(
  schoolYearId: number,
  page = 1,
  limit = 200
): Promise<EnrollProStudent[]> {
  const { data } = await getIntegrationV1LearnersPage(schoolYearId, page, limit);
  return data.map((r: any) => {
    const l = r.learner ?? r;
    return {
      id: l.id ?? 0,
      lrn: l.lrn ?? '',
      fullName: `${l.lastName ?? ''}, ${l.firstName ?? ''}`,
      firstName: l.firstName ?? '',
      lastName: l.lastName ?? '',
      middleName: l.middleName,
      sex: l.sex ?? 'MALE',
      birthDate: l.birthdate,
    };
  });
}

// ---------------------------------------------------------------------------
// School Years
// ---------------------------------------------------------------------------

/**
 * Returns available school years from EnrollPro.
 */
export async function getEnrollProSchoolYears(): Promise<EnrollProSchoolYear[]> {
  try {
    const token = await getAdminToken();
    const result = await fetchJSON(`${await getEnrollProBase()}/school-years`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const rows: any[] = result?.schoolYears ?? result?.years ?? result?.data ?? [];
    if (Array.isArray(rows) && rows.length > 0) {
      return rows
        .map((row) => {
          const id = Number(row?.id ?? row?.schoolYearId ?? row?.value);
          const yearLabel = String(row?.yearLabel ?? row?.label ?? row?.year ?? row?.schoolYear ?? '').trim();
          const statusRaw = String(row?.status ?? row?.schoolYearStatus ?? '').toUpperCase();
          const status: 'ACTIVE' | 'ARCHIVED' = statusRaw === 'ACTIVE' ? 'ACTIVE' : 'ARCHIVED';
          if (!Number.isFinite(id) || !yearLabel) return null;
          return { id, yearLabel, status } as EnrollProSchoolYear;
        })
        .filter((row): row is EnrollProSchoolYear => Boolean(row));
    }
  } catch { /* ignore fallback below */ }

  try {
    const active = await getIntegrationV1ActiveSchoolYear();
    if (active?.id && active?.yearLabel) {
      return [{ id: active.id, yearLabel: active.yearLabel, status: 'ACTIVE' }];
    }
  } catch { /* ignore */ }

  return [];
}

/**
 * Returns full school year details including term dates from EnrollPro.
 * GET /api/school-years/:id (admin auth)
 *
 * EnrollPro stores term dates as flat fields on the school year object:
 * term1Start, term1End, term2Start, term2End, term3Start, term3End, activeTerm
 */
export async function getEnrollProSchoolYearWithTerms(schoolYearId: number): Promise<{
  id: number;
  yearLabel: string;
  activeTerm: string | null;
  term1Start: string | null;
  term1End: string | null;
  term2Start: string | null;
  term2End: string | null;
  term3Start: string | null;
  term3End: string | null;
} | null> {
  try {
    const token = await getAdminToken();
    const result = await fetchJSON(`${await getEnrollProBase()}/school-years/${schoolYearId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const year = result?.year ?? result?.data?.year ?? result;
    if (!year) return null;
    return {
      id: Number(year.id),
      yearLabel: String(year.yearLabel ?? ''),
      activeTerm: year.activeTerm ?? null,
      term1Start: year.term1Start ?? null,
      term1End: year.term1End ?? null,
      term2Start: year.term2Start ?? null,
      term2End: year.term2End ?? null,
      term3Start: year.term3Start ?? null,
      term3End: year.term3End ?? null,
    };
  } catch (err: any) {
    logger.warn(`[EnrollProClient] Failed to fetch school year ${schoolYearId} details: ${err.message}`);
    return null;
  }
}

/**
 * Resolve the best school year context to use for EnrollPro sync calls.
 */
/**
 * RL-10a: choose the school year from EnrollPro's list.
 * The year EnrollPro marks ACTIVE always wins; a pinned/preferred label is only
 * a fallback. This prevents resolving an outgoing year during a partial outage.
 */
export function pickEnrollProSchoolYear<
  T extends { id: number; yearLabel: string; status?: string | null },
>(schoolYears: T[], preferredLabel?: string): T | undefined {
  if (schoolYears.length === 0) return undefined;
  const wanted = (preferredLabel ?? '').trim();
  const active = schoolYears.find((sy) => sy.status === 'ACTIVE');
  const byLabel = wanted
    ? schoolYears.find((sy) => String(sy.yearLabel).trim() === wanted)
    : undefined;
  const latest = [...schoolYears].sort((a, b) => b.id - a.id)[0];
  return active ?? byLabel ?? latest;
}

export async function resolveEnrollProSchoolYear(
  preferredLabel?: string,
): Promise<{ id: number; yearLabel: string; source: 'integration-active' | 'school-years' | 'env-fallback' }> {
  const envId = getEnrollProSchoolYearId();
  const envLabel = process.env.ENROLLPRO_SCHOOL_YEAR_LABEL ?? ''; // env fallback — empty if not set

  try {
    const active = await getIntegrationV1ActiveSchoolYear();
    if (active?.id && active?.yearLabel) {
      return { id: active.id, yearLabel: active.yearLabel, source: 'integration-active' };
    }
  } catch {
    // Try next fallback.
  }

  try {
    const schoolYears = await getEnrollProSchoolYears();
    if (schoolYears.length > 0) {
      const picked = pickEnrollProSchoolYear(schoolYears, preferredLabel);
      if (picked) {
        return { id: picked.id, yearLabel: picked.yearLabel, source: 'school-years' };
      }
    }
  } catch {
    // Fall through to env defaults.
  }

  // Last resort: use local DB resolver. The DB's EnrollPro externalId is
  // authoritative; the env var may be stale (e.g. from a previous year).
  try {
    const localYear = await getActiveSchoolYear();
    const dbExternalId = localYear.externalId;
    return {
      id: dbExternalId && dbExternalId > 0 ? dbExternalId : (Number.isFinite(envId) ? envId : 3),
      yearLabel: localYear.label,
      source: 'env-fallback',
    };
  } catch {
    try {
      const localLabel = await getActiveSchoolYearLabel();
      return {
        id: Number.isFinite(envId) ? envId : 3,
        yearLabel: localLabel,
        source: 'env-fallback',
      };
    } catch {
      return {
        id: Number.isFinite(envId) ? envId : 3,
        yearLabel: envLabel,
        source: 'env-fallback',
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Integration v1 — Read-only endpoints
// These are designed for companion systems (SMART, ATLAS, AIMS)
// Auth: X-Integration-Key header required for all integration v1 endpoints.
// ---------------------------------------------------------------------------

async function getIntegrationHeaders(): Promise<Record<string, string>> {
  const creds = await getEnrollProCredentials();
  const key = creds.integrationKey;
  if (!key) {
    throw new Error('ENROLLPRO_INTEGRATION_KEY not set — configure in Admin > System Settings or .env');
  }
  return { 'X-Integration-Key': key };
}

/**
 * Returns the active school year from EnrollPro's integration feed.
 * GET /api/integration/v1/school-year
 */
export async function getIntegrationV1ActiveSchoolYear(): Promise<{ id: number; yearLabel: string }> {
  const result = await fetchJSON(`${await getEnrollProBase()}/integration/v1/school-year`, {
    headers: await getIntegrationHeaders(),
  });
  return result?.data as { id: number; yearLabel: string };
}

/** A term window as published by EnrollPro's active-term contract. */
export interface TermWindow {
  identity: string;
  displayLabel: string;
  order: number;
  startDate: string;
  endDate: string;
  daysUntilStart?: number | null;
  startsWithinDays?: boolean | null;
}

export type EnrollProTermFormat = "TRIMESTER" | "QUARTERS";

export type EnrollProTermState =
  | "ACTIVE"
  | "UPCOMING"
  | "BETWEEN_TERMS"
  | "ENDED"
  | "UNSCHEDULED";

/**
 * Full `GET /api/integration/v1/active-term` payload.
 * `activeTerm` is null while no term is active (rollover gap, between terms,
 * after the last term) — never synthesize T1. `termState` explains the window.
 */
export interface EnrollProActiveTermPayload {
  schoolYearId: number;
  schoolYearLabel: string;
  termFormat: EnrollProTermFormat;
  termState: EnrollProTermState;
  /** Effective Manila calendar date, YYYY-MM-DD. */
  currentDate: string;
  /** Effective ISO timestamp (already mocked when Time Machine is on). */
  currentDateTime: string;
  timeSource: "SYSTEM" | "MOCKED";
  /** T1..T4 or null. */
  activeTerm: string | null;
  activeTermLabel: string | null;
  upcomingTerm: TermWindow | null;
  previousTerm: TermWindow | null;
}

/**
 * Returns the active term state from EnrollPro's master configuration node.
 * GET /api/integration/v1/active-term
 *
 * Uses X-Integration-Key authentication per EnrollPro's active term integration mandate.
 * Dependent microservices must query this endpoint on every session init / critical module load.
 *
 * Endpoint runs on-the-fly date comparison logic evaluating the server timestamp
 * against the stored grading period boundaries.
 */
export async function getIntegrationV1ActiveTerm(): Promise<EnrollProActiveTermPayload> {
  const result = await fetchJSON(`${await getEnrollProBase()}/integration/v1/active-term`, {
    headers: await getIntegrationHeaders(),
  });
  return result?.data as EnrollProActiveTermPayload;
}

/**
 * Returns a single page of enrolled learners from EnrollPro's integration feed.
 * GET /api/integration/v1/learners?schoolYearId=:id&page=:n&limit=:n
 */
export async function getIntegrationV1LearnersPage(
  schoolYearId: number,
  page = 1,
  limit = 200,
  updatedSince?: string,
): Promise<{ data: any[]; meta: { total: number; page: number; limit: number; totalPages: number } }> {
  const query = new URLSearchParams({
    schoolYearId: String(schoolYearId),
    page: String(page),
    limit: String(limit),
  });
  if (updatedSince) query.set('updatedSince', updatedSince);

  const result = await fetchJSON(
    `${await getEnrollProBase()}/integration/v1/learners?${query.toString()}`,
    { headers: await getIntegrationHeaders() }
  );
  return { data: result?.data ?? [], meta: result?.meta ?? { total: 0, page, limit, totalPages: 0 } };
}

/**
 * Fetches ALL enrolled learners across all pages from Integration v1.
 * Filters by school year by default; pass `null` to skip the SY filter and get all students.
 */
export async function getAllIntegrationV1Learners(schoolYearId?: number | null, updatedSince?: string): Promise<any[]> {
  const all: any[] = [];
  let page = 1;
  const limit = 200;

  let targetSY: number | undefined = schoolYearId === null ? undefined : (schoolYearId ?? undefined);
  if (targetSY === undefined && schoolYearId !== null) {
    try {
      const active = await getIntegrationV1ActiveSchoolYear();
      targetSY = active?.id;
    } catch { /* ignore */ }
  }

  // If no school year target, fetch unscoped (includes inactive students)
  if (!targetSY) {
    while (true) {
      const query = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (updatedSince) query.set('updatedSince', updatedSince);
      const result = await fetchJSON(`${await getEnrollProBase()}/integration/v1/learners?${query.toString()}`, {
        headers: await getIntegrationHeaders(),
      });
      const data = result?.data ?? [];
      const meta = result?.meta ?? { totalPages: 1 };
      all.push(...data);
      if (page >= meta.totalPages || data.length === 0) break;
      page++;
    }
    return all;
  }

  try {
    while (true) {
      const { data, meta } = await getIntegrationV1LearnersPage(targetSY ?? 3, page, limit, updatedSince);
      all.push(...data);
      if (page >= meta.totalPages || data.length === 0) break;
      page++;
    }
  } catch (err: any) {
    // If scoped schoolYearId query failed (e.g. School year not found), fallback to unscoped learners query
    console.warn(`[EnrollProClient] Scoped learners query for SY=${targetSY} failed (${err.message}). Retrying unscoped...`);
    all.length = 0;
    page = 1;
    while (true) {
      const query = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (updatedSince) query.set('updatedSince', updatedSince);
      const result = await fetchJSON(`${await getEnrollProBase()}/integration/v1/learners?${query.toString()}`, {
        headers: await getIntegrationHeaders(),
      });
      const data = result?.data ?? [];
      const meta = result?.meta ?? { totalPages: 1 };
      all.push(...data);
      if (page >= meta.totalPages || data.length === 0) break;
      page++;
    }
  }

  return all;
}

/**
 * Returns SMART-specific student feed with lifecycle indicators.
 * GET /api/integration/v1/default/smart/students
 * Returns eosyStatus, dropOutDate, transferOutDate, dropOutReason.
 * Paginated — fetches all pages automatically.
 */
export async function getSmartStudentsFeed(): Promise<any[]> {
  const all: any[] = [];
  let page = 1;
  const limit = 200;
  while (true) {
    const query = new URLSearchParams({ page: String(page), limit: String(limit) });
    const result = await fetchJSON(
      `${await getEnrollProBase()}/integration/v1/default/smart/students?${query.toString()}`,
      { headers: await getIntegrationHeaders() }
    );
    const data = result?.data ?? [];
    const meta = result?.meta ?? { totalPages: 1 };
    all.push(...data);
    if (page >= meta.totalPages || data.length === 0) break;
    page++;
  }
  return all;
}

/**
 * A row of the SMART transferee feed (contract v1.1, 2026-09-29).
 * Every active-year row contains every key; unknown stored values are null.
 */
export interface SmartTransfereeFeedRecord {
  enrollmentApplicationId?: number | null;
  enrollmentStatus?: string | null;
  lrn?: string | null;
  isPendingLrn?: boolean | null;
  fullName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  middleName?: string | null;
  extensionName?: string | null;
  gradeLevel?: { id?: number | null; name?: string | null; displayOrder?: number | null } | null;
  section?: { id?: number | null; name?: string | null; programType?: string | null } | null;
  enrolledAt?: string | null;
  eosyStatus?: string | null;
  dropOutDate?: string | null;
  dropOutReason?: string | null;
  transferOutDate?: string | null;
  // v1.1 additive fields
  previousSchoolName?: string | null;
  originatingSchoolId?: string | null;
  transferCertificateNo?: string | null;
  previousGenAve?: number | null;
  lastGradeCompleted?: string | null;
  sf9EligibilityStatus?: string | null;
  conditionalSubjectCodes?: string[] | null;
  hasSf9?: boolean | null;
  hasPsa?: boolean | null;
  isTemporarilyEnrolled?: boolean | null;
  schoolYear?: { id?: number | null; yearLabel?: string | null } | null;
}

export interface SmartTransfereeFeedResult {
  data: SmartTransfereeFeedRecord[];
  pageCount: number;
  total: number;
  generatedAt: string | null;
  scopeSchoolYearId: number | null;
  scopeSchoolYearLabel: string | null;
  contractVersion: string | null;
}

/**
 * Returns SMART-specific transferee feed.
 * GET /api/integration/v1/default/smart/transferees
 * Returns learners with learnerType: "TRANSFEREE" whose application is OFFICIALLY_ENROLLED
 * for the resolved school year. Paginated — fetches all pages automatically.
 *
 * When `schoolYearId` / `schoolYearLabel` are supplied, the response + metadata scope must
 * agree or the call throws (caller treats this as stale data and retains its last roster).
 */
export async function getSmartTransferees(opts?: {
  schoolYearId?: number;
  schoolYearLabel?: string;
}): Promise<SmartTransfereeFeedResult> {
  const all: SmartTransfereeFeedRecord[] = [];
  let page = 1;
  const limit = 200; // handoff: default 50, max 200
  let generatedAt: string | null = null;
  let scopeSchoolYearId: number | null = null;
  let scopeSchoolYearLabel: string | null = null;
  let contractVersion: string | null = null;
  let total = 0;

  while (true) {
    const query = new URLSearchParams({ page: String(page), limit: String(limit) });
    if (opts?.schoolYearId != null) query.set("schoolYearId", String(opts.schoolYearId));

    const result = await fetchJSON(
      `${await getEnrollProBase()}/integration/v1/default/smart/transferees?${query.toString()}`,
      { headers: await getIntegrationHeaders() }
    );
    const data = (result?.data ?? []) as SmartTransfereeFeedRecord[];
    const meta = result?.meta ?? { totalPages: 1 };

    const metaSyId = meta.scopeSchoolYearId != null ? Number(meta.scopeSchoolYearId) : null;
    const metaSyLabel = meta.scopeSchoolYearLabel != null ? String(meta.scopeSchoolYearLabel) : null;
    if (metaSyId != null) scopeSchoolYearId = metaSyId;
    if (metaSyLabel != null) scopeSchoolYearLabel = metaSyLabel;
    if (meta.generatedAt) generatedAt = String(meta.generatedAt);
    if (meta.contractVersion != null) contractVersion = String(meta.contractVersion);
    if (typeof meta.total === "number") total = meta.total;

    if (opts?.schoolYearId != null && metaSyId != null && metaSyId !== opts.schoolYearId) {
      throw new Error(
        `Transferee feed school-year mismatch: requested schoolYearId=${opts.schoolYearId}, got ${metaSyId}`
      );
    }
    if (opts?.schoolYearLabel && metaSyLabel && metaSyLabel !== opts.schoolYearLabel) {
      throw new Error(
        `Transferee feed school-year mismatch: requested schoolYear=${opts.schoolYearLabel}, got ${metaSyLabel}`
      );
    }

    all.push(...data);
    const totalPages = Number(meta.totalPages) || 1;
    if (page >= totalPages || data.length === 0) break;
    page++;
  }

  return { data: all, pageCount: page, total, generatedAt, scopeSchoolYearId, scopeSchoolYearLabel, contractVersion };
}

/**
 * Returns a single page of sections from EnrollPro's integration feed.
 * GET /api/integration/v1/sections?schoolYearId=:id&page=:n&limit=:n
 */
export async function getIntegrationV1Sections(
  schoolYearId?: number,
  page = 1,
  limit = 200,
): Promise<any[]> {
  const query = new URLSearchParams({ page: String(page), limit: String(limit) });
  if (schoolYearId) query.set('schoolYearId', String(schoolYearId));
  const result = await fetchJSON(`${await getEnrollProBase()}/integration/v1/sections?${query.toString()}`, {
    headers: await getIntegrationHeaders(),
  });
  return result?.data ?? [];
}

/**
 * Fetches ALL sections across all pages from EnrollPro's integration feed.
 */
export async function getAllIntegrationV1Sections(schoolYearId?: number): Promise<any[]> {
  const all: any[] = [];
  let page = 1;
  const limit = 200;

  while (true) {
    const data = await getIntegrationV1Sections(schoolYearId, page, limit);
    all.push(...data);
    if (data.length < limit) break;
    page++;
  }

  return all;
}

/**
 * Returns a single page of faculty from EnrollPro's integration feed.
 * GET /api/integration/v1/faculty?schoolYearId=:id&page=:n&limit=:n
 */
export async function getIntegrationV1FacultyPage(
  schoolYearId?: number,
  page = 1,
  limit = 50,
  includeInactive = false,
): Promise<{ data: IntegrationV1Faculty[]; meta: any }> {
  const query = new URLSearchParams({ page: String(page), limit: String(limit) });
  if (schoolYearId) query.set('schoolYearId', String(schoolYearId));
  if (includeInactive) query.set('includeInactive', 'true');
  const url = `${await getEnrollProBase()}/integration/v1/faculty?${query.toString()}`;
  const result = await fetchJSON(url, { headers: await getIntegrationHeaders() });
  return {
    data: (result?.data ?? []) as IntegrationV1Faculty[],
    meta: result?.meta ?? { total: (result?.data ?? []).length, page, limit, totalPages: 1 },
  };
}

/**
 * Returns all faculty from EnrollPro's integration feed.
 */
export async function getIntegrationV1Faculty(schoolYearId?: number): Promise<IntegrationV1Faculty[]> {
  const { data } = await getIntegrationV1FacultyPage(schoolYearId, 1, 50);
  return data;
}

/**
 * Fetches ALL faculty members across all pages from Integration v1.
 */
export async function getAllIntegrationV1Faculty(
  schoolYearId?: number,
  includeInactive = false,
): Promise<IntegrationV1Faculty[]> {
  const all: IntegrationV1Faculty[] = [];
  let page = 1;
  const limit = 200;

  while (true) {
    const { data, meta } = await getIntegrationV1FacultyPage(schoolYearId, page, limit, includeInactive);
    all.push(...data);
    if (page >= meta.totalPages || data.length === 0) break;
    page++;
  }

  return all;
}

/**
 * Find one faculty member by employeeId from integration v1.
 */
export async function findIntegrationV1FacultyByEmployeeId(
  employeeId: string,
  schoolYearId?: number,
  includeInactive = false,
): Promise<IntegrationV1Faculty | undefined> {
  const all = await getAllIntegrationV1Faculty(schoolYearId, includeInactive);
  const wanted = String(employeeId ?? '').trim();
  return all.find((f) => String(f.employeeId ?? '').trim() === wanted);
}

/**
 * Returns paginated learner roster for a specific section.
 * GET /api/integration/v1/sections/:sectionId/learners?page=:n&limit=:n
 */
export async function getIntegrationV1SectionLearners(
  sectionId: number,
  page = 1,
  limit = 50,
  updatedSince?: string,
): Promise<{ section: any; learners: any[]; total: number }> {
  const query = new URLSearchParams({ page: String(page), limit: String(limit) });
  if (updatedSince) query.set('updatedSince', updatedSince);
  const url = `${await getEnrollProBase()}/integration/v1/sections/${sectionId}/learners?${query.toString()}`;
  const result = await fetchJSON(url, { headers: await getIntegrationHeaders() });
  return {
    section: result?.data?.section ?? null,
    learners: result?.data?.learners ?? [],
    total: result?.meta?.total ?? 0,
  };
}

/**
 * Returns ALL learners in a section across all pages.
 */
export async function getAllIntegrationV1SectionLearners(sectionId: number, updatedSince?: string): Promise<any[]> {
  const all: any[] = [];
  let page = 1;
  const limit = 50;
  while (true) {
    const { learners, total } = await getIntegrationV1SectionLearners(sectionId, page, limit, updatedSince);
    all.push(...learners);
    if (all.length >= total || learners.length === 0) break;
    page++;
  }
  return all;
}

export interface EnrollProAuthResult {
  token?: string;
  user?: any;
  isReachable: boolean;
  invalidCredentials?: boolean;
  /**
   * EnrollPro verified the password but refuses to issue its own portal
   * session (`403 TEACHER_ACCESS_RESTRICTED` — subject teacher without a class
   * advisory or administrative assignment). This is still password proof:
   * EnrollPro checks credentials before the portal gate.
   */
  restricted?: boolean;
  restrictionMessage?: string;
}

/**
 * Validate teacher credentials against EnrollPro's auth endpoint.
 * POST /api/auth/login { accountName, password }
 */
export async function validateEnrollProTeacherCredentials(
  accountName: string,
  password: string,
): Promise<EnrollProAuthResult> {
  try {
    const result = await fetchJSON(`${await getEnrollProBase()}/auth/login`, {
      method: 'POST',
      body: JSON.stringify({ accountName, password }),
    });
    if (result?.token) {
      return { token: result.token, user: result.user, isReachable: true };
    }
    return { isReachable: true, invalidCredentials: true };
  } catch (err: any) {
    const classified = classifyEnrollProAuthError(String(err?.message ?? ''));
    if (classified.kind === 'invalid-credentials') {
      return { isReachable: true, invalidCredentials: true };
    }
    if (classified.kind === 'restricted') {
      // Password verified; only the EnrollPro portal session is refused.
      return {
        isReachable: true,
        restricted: true,
        restrictionMessage: classified.message,
      };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Health check & Public settings
// ---------------------------------------------------------------------------

/**
 * Returns true if EnrollPro is reachable.
 */
export async function checkEnrollProHealth(): Promise<boolean> {
  const base = await getEnrollProBase();
  try {
    const headers = await getIntegrationHeaders();
    await fetchJSON(`${base}/integration/v1/health`, { headers }, 3000);
    return true;
  } catch (err: any) {
    // Fall through to the unauthenticated health path only when the integration
    // key is missing; a network failure/timeout should fail fast, not retry.
    if (!String(err?.message ?? '').includes('ENROLLPRO_INTEGRATION_KEY')) return false;
  }
  try {
    await fetchJSON(`${base}/health`, undefined, 3000);
    return true;
  } catch {
    return false;
  }
}

export interface EnrollProPaletteColor {
  hex: string;
  hsl: string;
  foreground: string;
}

export interface EnrollProPublicSettings {
  schoolName: string;
  depedSchoolId?: string | null;
  schoolHeadName?: string;
  schoolHeadTitle?: string | null;
  region?: string | null;
  division?: string | null;
  district?: string | null;
  logoUrl: string | null;
  colorScheme: {
    palette: EnrollProPaletteColor[];
    extracted_at?: string;
  } | null;
  selectedAccentHsl: string | null;
  activeSchoolYearId: number | null;
  activeSchoolYearLabel: string | null;
  activeSchoolYearStatus: string | null;
  depedEmail: string | null;
  facebookPageUrl: string | null;
  schoolWebsite: string | null;
  enrollmentPhase: string | null;
  systemStatus: string | null;
  // EnrollPro's effective clock (reflects its time machine when enabled)
  currentSystemDate?: string | null;
  isTimeMachineEnabled?: boolean;
  systemDateOverride?: { mockedTimestamp: number; anchoredAt: number } | null;
  // School year boundaries (used to derive term dates as fallback)
  classOpeningDate?: string | null;
  classEndDate?: string | null;
  // Term dates from EP (if available)
  terms?: Array<{
    label: string;
    startDate: string;
    endDate: string;
  }>;
}

/**
 * Fetches public branding and school info from EnrollPro.
 * GET /api/settings/public
 */
export async function getEnrollProPublicSettings(): Promise<EnrollProPublicSettings> {
  return fetchJSON(`${await getEnrollProBase()}/settings/public`) as Promise<EnrollProPublicSettings>;
}

/**
 * Returns EnrollPro's effective "now" from /settings/public.
 * When EnrollPro's time machine is enabled, currentSystemDate is the simulated
 * date and advances in real time from the configured anchor. Returns null when
 * the field is missing/unparseable or EnrollPro is unreachable.
 *
 * The clock offset is cached briefly so request-path callers do not hit
 * EnrollPro on every deadline check; the cached value still advances with the
 * local clock. Pass `{ force: true }` for the authoritative scheduler run.
 */
let epClockOffsetMs: number | null = null;
let epClockFetchedAt = 0;
const EP_CLOCK_CACHE_MS = 60_000;

export async function getEnrollProNow(opts?: { force?: boolean }): Promise<Date | null> {
  const localNow = Date.now();
  if (!opts?.force && epClockOffsetMs !== null && localNow - epClockFetchedAt < EP_CLOCK_CACHE_MS) {
    return new Date(localNow + epClockOffsetMs);
  }

  try {
    const settings = await getEnrollProPublicSettings();
    if (!settings?.currentSystemDate) return null;
    const parsed = new Date(settings.currentSystemDate);
    if (Number.isNaN(parsed.getTime())) return null;
    epClockOffsetMs = parsed.getTime() - localNow;
    epClockFetchedAt = localNow;
    return parsed;
  } catch {
    // Keep advancing from the last known offset during an EnrollPro outage.
    return epClockOffsetMs !== null ? new Date(localNow + epClockOffsetMs) : null;
  }
}

export interface EnrollProPublicConfig {
  schoolName?: string | null;
  depedSchoolId?: string | null;
  region?: string | null;
  division?: string | null;
  district?: string | null;
}

/**
 * Lightweight institutional identity endpoint.
 * GET /api/system/public-config
 * Used as a district fallback for EnrollPro deployments whose
 * /settings/public payload does not include the district yet.
 */
export async function getEnrollProPublicConfig(): Promise<EnrollProPublicConfig> {
  return fetchJSON(`${await getEnrollProBase()}/system/public-config`) as Promise<EnrollProPublicConfig>;
}

// ---------------------------------------------------------------------------
// Admissions, BOSY, Remedial & EOSY Endpoints
// ---------------------------------------------------------------------------

/**
 * Returns learner records for the ApplicationTracker using the integration v1 endpoint.
 * GET /api/integration/v1/learners — the /api/applications listing route is not mounted.
 */
export async function getEnrollProApplications(params?: {
  status?: string;
  schoolYearId?: number;
  gradeLevel?: string;
  page?: number;
  limit?: number;
  search?: string;
}): Promise<any> {
  try {
    const schoolYearId = params?.schoolYearId ?? (await resolveEnrollProSchoolYear())?.id;
    if (!schoolYearId) {
      logger.warn('[EnrollProClient] getEnrollProApplications: could not resolve schoolYearId');
      return { applications: [], total: 0 };
    }
    const page = params?.page ?? 1;
    const limit = params?.limit ?? 50;
    const { data, meta } = await getIntegrationV1LearnersPage(schoolYearId, page, limit);
    const applications = data.map((r: any) => {
      const l = r.learner ?? r;
      return {
        id: l.id,
        applicationId: l.id,
        lrn: l.lrn ?? '',
        firstName: l.firstName ?? '',
        lastName: l.lastName ?? '',
        middleName: l.middleName ?? '',
        sex: l.sex ?? '',
        gradeLevel: l.gradeLevel ?? l.gradeLevelName ?? '',
        status: l.status ?? 'ENROLLED',
        schoolYearId,
      };
    });
    return { applications, total: meta.total, page, limit, totalPages: meta.totalPages };
  } catch (err: any) {
    logger.warn(`[EnrollProClient] getEnrollProApplications failed: ${err.message}`);
    return { applications: [], total: 0 };
  }
}

export async function getEnrollProBosyQueue(params?: {
  schoolYearId?: number;
  gradeLevel?: string;
  page?: number;
  limit?: number;
  search?: string;
}): Promise<any> {
  try {
    const token = await getAdminToken();
    const query = new URLSearchParams();
    if (params?.schoolYearId) query.set('schoolYearId', String(params.schoolYearId));
    if (params?.gradeLevel) query.set('gradeLevel', params.gradeLevel);
    if (params?.page) query.set('page', String(params.page));
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.search) query.set('search', params.search);
    const qs = query.toString();
    return await fetchJSON(`${await getEnrollProBase()}/bosy/queue${qs ? '?' + qs : ''}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    return { data: [], total: 0 };
  }
}

export async function getEnrollProRemedialPending(params?: {
  schoolYearId?: number;
  gradeLevel?: string;
  page?: number;
  limit?: number;
  search?: string;
  /** Throw instead of silently returning an empty page (sync paths need this). */
  throwOnError?: boolean;
}): Promise<any> {
  try {
    const token = await getAdminToken();
    const query = new URLSearchParams();
    if (params?.schoolYearId) query.set('schoolYearId', String(params.schoolYearId));
    if (params?.gradeLevel) query.set('gradeLevel', params.gradeLevel);
    if (params?.page) query.set('page', String(params.page));
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.search) query.set('search', params.search);
    const qs = query.toString();
    return await fetchJSON(`${await getEnrollProBase()}/remedial/pending${qs ? '?' + qs : ''}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (err: any) {
    if (params?.throwOnError) {
      throw new Error(`EnrollPro remedial feed unavailable: ${err?.message ?? String(err)}`);
    }
    return { items: [], total: 0 };
  }
}

export async function getEnrollProEosySections(schoolYearId?: number): Promise<any> {
  const token = await getAdminToken();
  const qs = schoolYearId ? `?schoolYearId=${schoolYearId}` : '';
  return await fetchJSON(`${await getEnrollProBase()}/eosy/sections${qs}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export async function getEnrollProEosySectionRecords(sectionId: number): Promise<any> {
  const token = await getAdminToken();
  return await fetchJSON(`${await getEnrollProBase()}/eosy/sections/${sectionId}/records`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export async function getEnrollProEosySF5(sectionId: number): Promise<any> {
  try {
    const token = await getAdminToken();
    return await fetchJSON(`${await getEnrollProBase()}/eosy/sections/${sectionId}/exports/sf5`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    return null;
  }
}

export async function getEnrollProEosySF6(schoolYearId: number): Promise<any> {
  try {
    const token = await getAdminToken();
    return await fetchJSON(`${await getEnrollProBase()}/eosy/exports/sf6?schoolYearId=${schoolYearId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface EnrollProTeacher {
  id: number;
  employeeId: string;
  firstName: string;
  lastName: string;
  middleName?: string;
  email: string;
  contactNumber?: string;
  designationTitle?: string;
  specialization?: string;
  department?: string;
  plantillaPosition?: string;
  sex?: string;
  isActive: boolean;
  subjects: any[];
  // Personnel service status (EnrollPro 2026-12-05 contract). Additive.
  serviceStatus?: string | null;
  serviceReason?: string | null;
  serviceEffectiveDate?: string | null;
  serviceStatusSource?: string | null;
  serviceUntilDate?: string | null;
  // On-leave details (EnrollPro 2026-12-08 contract). Additive.
  serviceRemarks?: string | null;
  serviceEvidencePaths?: string[] | null;
  serviceStatusChangedAt?: string | null;
  portalActive?: boolean;
}

export interface EnrollProSectionWithGradeLevel {
  id: number;
  name: string;
  sortOrder: number;
  maxCapacity: number;
  programType: string;
  isHomogeneous: boolean;
  enrolledCount: number;
  advisingTeacher: { id: number; name: string } | null;
  gradeLevelId: number;
  gradeLevelName: string;
  displayOrder: number;
}

export interface EnrollProStudent {
  id: number;
  lrn: string;
  fullName: string;
  firstName: string;
  lastName: string;
  middleName?: string;
  suffix?: string;
  sex: 'MALE' | 'FEMALE';
  birthDate?: string;
  address?: string;
  parentGuardianName?: string;
  parentGuardianContact?: string;
  learningProgram?: string;
  dateEnrolled?: string;
  // Extended DepEd SF1 fields
  religion?: string;
  motherTongue?: string;
  barangay?: string;
  city?: string;
  province?: string;
  fatherName?: string;
  fatherContact?: string;
  motherName?: string;
  motherContact?: string;
  ipCommunity?: boolean;
  is4PsBeneficiary?: boolean;
  disability?: string;
  isBalikAral?: boolean;
}

export interface EnrollProSchoolYear {
  id: number;
  yearLabel: string;
  status: 'ACTIVE' | 'ARCHIVED';
}

export interface EnrollProFaculty {
  teacherId: number;
  employeeId: string;
  email: string;
  firstName: string;
  lastName: string;
  middleName?: string;
  fullName: string;
  isActive: boolean;
  isClassAdviser: boolean;
  advisorySectionId: number | null;
  advisorySectionName: string | null;
  advisorySectionGradeLevelId: number | null;
  advisorySectionGradeLevelName: string | null;
  schoolId: number;
  schoolYearId: number;
  schoolYearLabel: string;
}

export interface IntegrationV1Faculty {
  teacherId: number;
  employeeId: string;
  firstName: string;
  lastName: string;
  middleName?: string;
  fullName: string;
  email: string;
  contactNumber?: string;
  specialization?: string;
  isActive: boolean;
  sectionCount: number;
  isClassAdviser: boolean;
  advisorySectionId: number | null;
  advisorySectionName: string | null;
  advisorySectionGradeLevelId: number | null;
  advisorySectionGradeLevelName: string | null;
  schoolYearId: number;
  schoolYearLabel: string;
  // Personnel service status (EnrollPro 2026-12-05 contract). Additive.
  serviceStatus?: string | null;
  serviceReason?: string | null;
  serviceEffectiveDate?: string | null;
  serviceStatusSource?: string | null;
  serviceUntilDate?: string | null;
  serviceRemarks?: string | null;
  serviceEvidencePaths?: string[] | null;
  serviceStatusChangedAt?: string | null;
  portalActive?: boolean;
}

// ---------------------------------------------------------------------------
// Back-subjects / Deficiency feed
// Returns learners who are conditionally promoted with their failed subjects.
// GET /api/v1/integration/smart/back-subjects?schoolYear=...
// Auth: X-Integration-Key
// ---------------------------------------------------------------------------

export interface BackSubjectDeficiency {
  subjectCode: string;
  subjectName: string;
  gradeLevel: string;
  finalRating: number;
}

export interface BackSubjectLearner {
  lrn: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  deficiencies: BackSubjectDeficiency[];
}

export async function fetchBackSubjects(
  schoolYear?: string,
): Promise<BackSubjectLearner[]> {
  try {
    const headers = await getIntegrationHeaders();
    const base = await getEnrollProBase();
    const query = new URLSearchParams();
    if (schoolYear) query.set('schoolYear', schoolYear);
    const qs = query.toString();
    const url = `${base}/integration/smart/back-subjects${qs ? '?' + qs : ''}`;
    const result = await fetchJSON(url, { headers });
    return (result?.data as BackSubjectLearner[]) ?? [];
  } catch (err: any) {
    logger.warn(`[EnrollProClient] fetchBackSubjects failed: ${err.message}`);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Media photos — time-limited HMAC signed URLs
// GET  /api/v1/media/signed-url/:entityType/:id
// POST /api/v1/media/signed-urls
// Auth: X-Integration-Key. The signed file URL itself needs no auth header.
// ---------------------------------------------------------------------------

export type EnrollProMediaEntityType = 'learner' | 'teacher';

export interface EnrollProSignedMediaUrl {
  signedUrl: string | null;
  expiresAt: string | null;
  expiresInSeconds: number | null;
}

export interface EnrollProMediaItem {
  entityType: string;
  id: string | number;
}

export interface EnrollProBatchSignedMediaUrl {
  entityType: EnrollProMediaEntityType;
  id: string;
  signedUrl: string | null;
  expiresAt: string | null;
}

/**
 * Maps both canonical and alias entity types onto the two supported kinds.
 * Returns null for anything else so callers can reject unsupported input.
 */
export function normalizeMediaEntityType(entityType: string): EnrollProMediaEntityType | null {
  const value = String(entityType).trim().toLowerCase();
  if (value === 'learner' || value === 'student') return 'learner';
  if (value === 'teacher' || value === 'personnel') return 'teacher';
  return null;
}

function stripApiSuffix(base: string): string {
  return base.replace(/\/+$/, '').replace(/\/api$/i, '');
}

async function getMediaBase(): Promise<string> {
  return `${stripApiSuffix(await getEnrollProBase())}/api/v1/media`;
}

function isNotFoundError(err: unknown): boolean {
  return /HTTP 404\b/.test(String((err as { message?: string } | null)?.message ?? ''));
}

async function absolutizeMediaUrl(signedUrl: string): Promise<string> {
  if (/^https?:\/\//i.test(signedUrl)) return signedUrl;
  const origin = stripApiSuffix(await getEnrollProBase());
  return `${origin}${signedUrl.startsWith('/') ? '' : '/'}${signedUrl}`;
}

/**
 * Returns a signed URL for one learner/teacher photo.
 * A 404 (entity exists but has no uploaded photo) resolves to `signedUrl: null`.
 */
export async function getEnrollProMediaSignedUrl(
  entityType: string,
  id: string | number,
): Promise<EnrollProSignedMediaUrl> {
  const normalized = normalizeMediaEntityType(entityType);
  if (!normalized) throw new Error(`Unsupported media entityType: ${entityType}`);

  const url = `${await getMediaBase()}/signed-url/${normalized}/${encodeURIComponent(String(id))}`;
  try {
    const result = await fetchJSON(url, { headers: await getIntegrationHeaders() });
    if (!result?.signedUrl) {
      return { signedUrl: null, expiresAt: null, expiresInSeconds: null };
    }
    return {
      signedUrl: await absolutizeMediaUrl(result.signedUrl),
      expiresAt: result.expiresAt ?? null,
      expiresInSeconds: result.expiresInSeconds ?? null,
    };
  } catch (err) {
    if (isNotFoundError(err)) {
      return { signedUrl: null, expiresAt: null, expiresInSeconds: null };
    }
    throw err;
  }
}

/**
 * Batch variant for rosters. EnrollPro accepts up to 200 items per call;
 * larger inputs are chunked here. Missing photos resolve to `signedUrl: null`.
 */
export async function getEnrollProMediaSignedUrls(
  items: EnrollProMediaItem[],
): Promise<EnrollProBatchSignedMediaUrl[]> {
  if (items.length === 0) return [];

  const normalized = items.map((item) => {
    const entityType = normalizeMediaEntityType(item.entityType);
    if (!entityType) throw new Error(`Unsupported media entityType: ${item.entityType}`);
    return { entityType, id: String(item.id) };
  });

  const headers = { ...(await getIntegrationHeaders()), 'Content-Type': 'application/json' };
  const base = await getMediaBase();
  const results: EnrollProBatchSignedMediaUrl[] = [];

  for (let offset = 0; offset < normalized.length; offset += 200) {
    const chunk = normalized.slice(offset, offset + 200);
    const result = await fetchJSON(`${base}/signed-urls`, {
      method: 'POST',
      body: JSON.stringify({ items: chunk }),
      headers,
    });
    const returned = Array.isArray(result?.items) ? result.items : [];

    for (let i = 0; i < chunk.length; i++) {
      const requested = chunk[i];
      // Match by identity first — EnrollPro does not guarantee response order.
      const match =
        returned.find(
          (row: any) =>
            String(row?.id) === requested.id &&
            normalizeMediaEntityType(String(row?.entityType)) === requested.entityType,
        ) ??
        (String(returned[i]?.id) === requested.id ? returned[i] : undefined);

      results.push({
        entityType: requested.entityType,
        id: requested.id,
        signedUrl: match?.signedUrl ? await absolutizeMediaUrl(match.signedUrl) : null,
        expiresAt: match?.expiresAt ?? null,
      });
    }
  }

  return results;
}
