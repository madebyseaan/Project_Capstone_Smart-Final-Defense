import axios from "axios";
import type {
  TermFinalizationActionResponse,
  TermFinalizationOverview,
  TermFinalizeStatusSubject,
  TermGradesResponse,
} from "./termFinalizationTypes";
import type { EosyFinalizationOverview } from "./eosyTypes";

const API_URL = "/api";

// Export server URL for constructing upload URLs
export const SERVER_URL = "";

// ─── Multi-session helpers ────────────────────────────────────────
// Each portal (admin/teacher/registrar) gets its own storage keys
// so multiple users can be logged in simultaneously.
export type PortalRole = "admin" | "teacher" | "registrar";

export function getPortalRole(): PortalRole {
  const path = window.location.pathname;
  if (path.startsWith("/admin")) return "admin";
  if (path.startsWith("/registrar")) return "registrar";
  return "teacher";
}

// Login screen that belongs to a portal — keeps each role on its own sign-in.
export function getPortalLoginPath(role?: PortalRole): string {
  const resolved = role || getPortalRole();
  return resolved === "teacher" ? "/login" : `/login/${resolved}`;
}

export function getTokenKey(role?: PortalRole): string {
  return `token_${role || getPortalRole()}`;
}

export function getUserKey(role?: PortalRole): string {
  return `user_${role || getPortalRole()}`;
}

export function getPortalToken(): string | null {
  return sessionStorage.getItem(getTokenKey());
}

export function getRefreshTokenKey(role?: PortalRole): string {
  return `refreshToken_${role || getPortalRole()}`;
}

export function getPortalRefreshToken(): string | null {
  return sessionStorage.getItem(getRefreshTokenKey());
}

export function getPortalUser(): Record<string, unknown> | null {
  try {
    const raw = sessionStorage.getItem(getUserKey());
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

// Create axios instance with cookie-based auth
const api = axios.create({
  baseURL: API_URL,
  withCredentials: true, // Send cookies cross-origin
});

// Attach role-specific token as Authorization header (multi-session support)
api.interceptors.request.use((config) => {
  const token = getPortalToken();
  if (token) {
    config.headers.set("Authorization", `Bearer ${token}`);
  }
  return config;
});

// CSRF: read x-csrf-token cookie and send as header on every request
export function getCsrfToken(): string {
  return (
    document.cookie
      .split("; ")
      .find((row) => row.startsWith("x-csrf-token="))
      ?.split("=")
      .slice(1)
      .join("=") ?? ""
  );
}

api.interceptors.request.use((config) => {
  const method = config.method?.toUpperCase();
  if (method && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    const csrfToken = getCsrfToken();
    if (csrfToken) {
      config.headers.set("x-csrf-token", csrfToken);
    }
  }
  return config;
});

// Track refresh state to avoid multiple simultaneous refresh calls
let isRefreshing = false;
let failedQueue: Array<{
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}> = [];

const processQueue = (error: unknown, token: string | null = null) => {
  failedQueue.forEach((prom) => {
    if (error) prom.reject(error);
    else prom.resolve(token);
  });
  failedQueue = [];
};

// Handle 401 responses — attempt refresh before redirecting to login
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    // CSRF token expired/missing: a GET re-issues the readable cookie, then retry once.
    // Must be handled before the 401/403 refresh branch below (refresh does not renew CSRF).
    const errText = `${error.response?.data?.error ?? ""} ${error.response?.data?.message ?? ""}`;
    if (error.response?.status === 403 && /csrf/i.test(errText) && !originalRequest._csrfRetry) {
      originalRequest._csrfRetry = true;
      try {
        await api.get("/health");
      } catch {
        /* ignore — retry will surface the error if it persists */
      }
      return api(originalRequest);
    }

    // Skip refresh for login/refresh endpoints to avoid loops
    const skipRefreshPaths = ["/auth/login", "/auth/refresh"];
    const isSkipPath = skipRefreshPaths.some((path) => originalRequest.url?.includes(path));

    // A 403 is only a session problem when it says the token is bad. Other 403s
    // ("not authorized for this class", archived/locked) are legitimate refusals and
    // must not trigger a refresh + logout.
    const isAuthFailure =
      error.response?.status === 401 ||
      (error.response?.status === 403 && /invalid or expired token|jwt|unauthorized/i.test(errText));

    if (isAuthFailure && !originalRequest._retry && !isSkipPath) {
      if (isRefreshing) {
        // Queue this request until refresh completes
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        }).then(() => api(originalRequest));
      }

      originalRequest._retry = true;
      isRefreshing = true;

      try {
        // Send role-specific refresh token via header
        const refreshToken = getPortalRefreshToken();
        const refreshResponse = await api.post("/auth/refresh", {}, {
          headers: refreshToken ? { "x-refresh-token": refreshToken } : undefined,
        });
        // Store new tokens per role
        if (refreshResponse.data?.token) {
          sessionStorage.setItem(getTokenKey(), refreshResponse.data.token);
        }
        if (refreshResponse.data?.refreshToken) {
          sessionStorage.setItem(getRefreshTokenKey(), refreshResponse.data.refreshToken);
        }
        processQueue(null, "refreshed");
        return api(originalRequest);
      } catch (refreshError) {
        processQueue(refreshError, null);
        // Redirect to the current portal's own login on failed refresh
        window.location.href = getPortalLoginPath();
        return Promise.reject(refreshError);
      } finally {
        isRefreshing = false;
      }
    }

    // Retry once on 429 (rate limited)
    if (error.response?.status === 429 && !originalRequest._retry429) {
      originalRequest._retry429 = true;
      const retryAfter = parseInt(error.response.headers?.["retry-after"] ?? "2", 10) || 2;
      await new Promise((r) => setTimeout(r, retryAfter * 1000));
      return api(originalRequest);
    }

    return Promise.reject(error);
  }
);

// Types
export interface User {
  id: string;
  username: string;
  role: "TEACHER" | "ADMIN" | "REGISTRAR";
  firstName?: string;
  lastName?: string;
}

export interface Teacher {
  id: string;
  userId: string;
  employeeId: string;
  specialization?: string;
  user: {
    firstName: string;
    lastName: string;
  };
}

export interface Student {
  id: string;
  lrn: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  suffix?: string;
  gender?: string;
}

export interface Subject {
  id: string;
  code: string;
  name: string;
  type: string;
  writtenWorkWeight: number;
  perfTaskWeight: number;
  quarterlyAssessWeight: number;
  // Atlas rotation metadata — null = non-rotating subject
  rotationTermGroupId?: string | null;
  rotationTermRank?: number | null;
  rotationOutputLabel?: string | null;
}

export interface Section {
  id: string;
  name: string;
  gradeLevel: string;
  schoolYear: string;
  program?: string;
  adviser?: string;
  enrollProId?: number | null;
  enrollments?: {
    student: Student;
  }[];
  _count?: {
    enrollments: number;
  };
}

export interface ClassCover {
  /** Substitute teacher's display name. */
  teacherName: string;
  from: string | null;
  /** null = no end date ("until further notice"). */
  until: string | null;
}

/** Present when the viewer is the substitute covering someone else's class. */
export interface ClassCovering {
  ownerName: string;
  from: string | null;
  until: string | null;
}

export interface ClassAssignment {
  id: string;
  teacherId: string;
  subjectId: string;
  sectionId: string;
  schoolYear: string;
  teachingMinutes?: number | null;
  isActive?: boolean;
  archivedAt?: string | null;
  archivedReason?: string | null;
  successorTeacherId?: string | null;
  source?: string;
  successorTeacherName?: string | null;
  aimsCourseId?: string | null;
  /** Temporary cover from ATLAS `coveredBy`; null/absent = no cover. */
  cover?: ClassCover | null;
  /** Present when the viewer is the substitute for this class. */
  coveringFor?: ClassCovering | null;
  subject: Subject;
  section: Section;
  effectiveWeights?: {
    ww: number;
    pt: number;
    qa: number;
    source: "subject-override" | "subject-type" | "generic-fallback";
  };
}

export interface ScoreItem {
  name: string;
  score: number;
  maxScore: number;
  description?: string;
  date?: string;
  isAims?: boolean;
  assessmentId?: string;
}

export interface Grade {
  id: string;
  studentId: string;
  classAssignmentId: string;
  term: "T1" | "T2" | "T3";
  writtenWorkScores: ScoreItem[] | null;
  perfTaskScores: ScoreItem[] | null;
  examScores: ScoreItem[] | null;
  quarterlyAssessScore: number | null;
  quarterlyAssessMax: number | null;
  qaDescription?: string | null;
  qaDate?: string | null;
  writtenWorkPS: number | null;
  perfTaskPS: number | null;
  quarterlyAssessPS: number | null;
  initialGrade: number | null;
  quarterlyGrade: number | null;
  qualitativeDescriptor?: string | null;
  remarks?: string;
  status?: "DRAFT" | "FINALIZED" | "LOCKED";
  isArchived?: boolean;
}

export interface ClassRecord {
  student: Student;
  grades: Grade[];
}

export interface GradeDeadlineInfo {
  termEndDate: string | null;
  effectiveNow?: string | null;
  daysRemaining: number | null;
  urgencyLevel: 'none' | 'warn' | 'urgent' | 'critical' | 'overdue';
  currentTerm: string;
  hasIncompleteClasses: boolean;
  incompleteCount: number;
  incompleteClasses: { subjectName: string; sectionName: string; gradedCount: number; totalStudents: number }[];
  t1EndDate?: string | null;
  t2EndDate?: string | null;
  t3EndDate?: string | null;
  gradeLock?: boolean;
}

export interface TermWindow {
  identity: string;
  displayLabel: string;
  order: number;
  startDate: string;
  endDate: string;
  daysUntilStart?: number | null;
  startsWithinDays?: boolean | null;
}

export type TermState =
  | 'ACTIVE'
  | 'UPCOMING'
  | 'BETWEEN_TERMS'
  | 'ENDED'
  | 'UNSCHEDULED'
  | 'UNKNOWN';

export interface ArchivedClassInfo {
  id: string;
  kind: 'TRANSFERRED' | 'REMOVED' | 'ENROLLPRO_REMOVED' | 'SUSPENDED' | 'ADMIN_REMOVED' | 'YEAR_ARCHIVE';
  subjectName: string;
  subjectCode: string;
  sectionName: string;
  gradeLevel: string;
  archivedAt: string | null;
  archivedReason: string | null;
  hasGrades: boolean;
  successorTeacherName: string | null;
}

export interface InheritedGrade {
  studentId: string;
  term: string;
  quarterlyGrade: number | null;
  inheritedFrom: string;
  classAssignmentId: string;
  id?: string;
  writtenWorkScores?: ScoreItem[] | null;
  perfTaskScores?: ScoreItem[] | null;
  examScores?: ScoreItem[] | null;
  quarterlyAssessScore?: number | null;
  quarterlyAssessMax?: number | null;
  qaDescription?: string | null;
  qaDate?: string | null;
  writtenWorkPS?: number | null;
  perfTaskPS?: number | null;
  quarterlyAssessPS?: number | null;
  initialGrade?: number | null;
  qualitativeDescriptor?: string | null;
}

export interface InheritedFromTeacher {
  name: string;
  termsCovered: string[];
}

export interface RotationSibling {
  classAssignmentId: string;
  subjectName: string;
  term: string;
  isMine: boolean;
  teacherName: string;
}

// EnrollPro media photos (signed URLs via SMART server proxy)
export type MediaEntityType = "learner" | "teacher";

export interface MediaSignedUrl {
  signedUrl: string | null;
  expiresAt: string | null;
  expiresInSeconds: number | null;
}

export interface MediaBatchItem {
  entityType: MediaEntityType;
  id: string;
  signedUrl: string | null;
  expiresAt: string | null;
}

export const mediaApi = {
  getPhotoUrl: (entityType: MediaEntityType, id: string | number) =>
    api.get<MediaSignedUrl>(
      `/integration/media/photo-url/${entityType}/${encodeURIComponent(String(id))}`,
    ),
  getPhotoUrls: (items: Array<{ entityType: MediaEntityType; id: string | number }>) =>
    api.post<{ items: MediaBatchItem[] }>("/integration/media/photo-urls", { items }),
};

// Auth API
export const authApi = {
  login: (email: string, password: string) =>
    api.post<{ token: string; user: User; message: string }>("/auth/login", {
      email,
      password,
    }),
  me: () => api.get<User>("/auth/me"),
  logout: () => api.post("/auth/logout"),
  refresh: () => api.post<{ token: string }>("/auth/refresh"),
};

// Grades API
export const gradesApi = {
  getDashboard: () =>
    api.get<{
      teacher: Teacher & { name: string };
      stats: {
        totalClasses: number;
        totalSections?: number;
        totalStudents: number;
        subjects: string[];
        archivedClassesCount?: number;
      };
      classAssignments: ClassAssignment[];
      archivedClassesCount?: number;
      removedCount?: number;
      transferredCount?: number;
      archivedClasses?: ArchivedClassInfo[];
      currentTerm: string;
      currentSchoolYear?: string;
      /** Additive EnrollPro term context (FIX-03a). */
      termState?: TermState;
      currentDate?: string | null;
      timeSource?: 'SYSTEM' | 'MOCKED' | 'UNKNOWN';
      upcomingTerm?: TermWindow | null;
      gradeDeadline?: GradeDeadlineInfo | null;
    }>("/grades/dashboard"),

  getDashboardStats: () =>
    api.get<{
      classStats: {
        id: string;
        subjectCode: string;
        subjectName: string;
        sectionName: string;
        gradeLevel: string;
        totalStudents: number;
        gradedCount: number;
        avgGrade: number | null;
        passingRate: number;
        studentsAtRisk: { id: string; name: string; grade: number; class: string }[];
        honorsStudents: { id: string; name: string; grade: number; honor: string }[];
        withHonorsStudents: { id: string; name: string; grade: number; honor: string }[];
        rotationTermRank?: number | null;
        rotationOffTerm?: boolean;
      }[];
      summary: {
        totalClasses: number;
        totalStudents: number;
        totalGraded: number;
        gradeSubmissionRate: number;
        overallPassingRate: number;
        studentsAtRisk: { id: string; name: string; grade: number; class: string }[];
        studentsAtRiskCount: number;
      };
      archivedClassesCount?: number;
      removedCount?: number;
      transferredCount?: number;
      archivedClasses?: ArchivedClassInfo[];
      gradeDeadline?: GradeDeadlineInfo | null;
    }>("/grades/dashboard-stats"),

  getMyClasses: () => api.get<ClassAssignment[]>("/grades/my-classes"),

  getClassRecord: (classAssignmentId: string, term?: string) =>
    api.get<{
      classAssignment: ClassAssignment;
      classRecord: ClassRecord[];
      gradingMode: GradingMode;
      currentTerm?: "T1" | "T2" | "T3";
      effectiveNow?: string | null;
      effectiveWeights?: {
        ww: number;
        pt: number;
        qa: number;
        source: "subject-override" | "subject-type" | "generic-fallback";
      };
      termDates?: {
        t1StartDate?: string | null;
        t1EndDate?: string | null;
        t2StartDate?: string | null;
        t2EndDate?: string | null;
        t3StartDate?: string | null;
        t3EndDate?: string | null;
        derived?: boolean;
      };
      gradeLock?: boolean;
      locks?: {
        systemLocked: boolean;
        yearLocked: boolean;
        yearLockedBy?: string | null;
        yearLockedAt?: string | null;
        termLocks: { T1: boolean; T2: boolean; T3: boolean };
      };
      inheritedGrades?: InheritedGrade[];
      inheritedFromTeachers?: InheritedFromTeacher[];
      successorTeacherName?: string | null;
      rotationSiblings?: RotationSibling[] | null;
    }>(`/grades/class-record/${classAssignmentId}`, {
      params: term ? { term } : {},
    }),

  saveGrade: (data: {
    studentId: string;
    classAssignmentId: string;
    term: string;
    writtenWorkScores?: ScoreItem[];
    perfTaskScores?: ScoreItem[];
    examScores?: ScoreItem[];
    quarterlyAssessScore?: number;
    quarterlyAssessMax?: number;
    qaDescription?: string;
    qaDate?: string;
    qualitativeDescriptor?: string;
  }) => api.post<Grade>("/grades/grade", data),

  saveGradeBatch: (data: {
    classAssignmentId: string;
    term: string;
    updates: Array<{
      studentId: string;
      writtenWorkScores?: ScoreItem[];
      perfTaskScores?: ScoreItem[];
      examScores?: ScoreItem[];
      quarterlyAssessScore?: number;
      quarterlyAssessMax?: number;
      qaDescription?: string;
      qaDate?: string;
    }>;
  }) => api.post<{ savedCount: number; skipped: Array<{ studentId: string; reason: string }> }>("/grades/grade/batch", data),

  deleteGrade: (gradeId: string) => api.delete(`/grades/grade/${gradeId}`),

  clearScores: (classAssignmentId: string, term: string) =>
    api.post<{ message: string; count: number }>("/grades/clear-scores", {
      classAssignmentId,
      term,
    }),

  getMasteryDistribution: (gradeLevel?: string, sectionId?: string) =>
    api.get<{
      distribution: {
        outstanding: number;
        verySatisfactory: number;
        satisfactory: number;
        fairlySatisfactory: number;
        didNotMeet: number;
      };
      totalStudents: number;
      totalGrades: number;
      filters: {
        gradeLevels: string[];
        sections: { id: string; name: string; gradeLevel: string }[];
      };
    }>("/grades/mastery-distribution", {
      params: { gradeLevel, sectionId },
    }),

  getAdvisoryHonors: (term?: string) =>
    api.get<{
      advisoryHonors: { id: string; name: string; grade: number; honor: string; class: string }[];
      withHonors: { id: string; name: string; grade: number; honor: string; class: string }[];
      hasAdvisory: boolean;
    }>("/grades/advisory-honors", { params: { term } }),

  deleteClassAssignment: (id: string) =>
    api.delete<{ message: string }>(`/grades/class-assignment/${id}`),

  deleteAllArchivedClassAssignments: () =>
    api.delete<{ message: string; count: number }>("/grades/class-assignments/archived/all"),

  getDeadlineStatus: () =>
    api.get<{ gradeDeadline: GradeDeadlineInfo | null }>("/grades/deadline-status"),

  getTransmutationTable: () =>
    api.get<Array<{ id: string; minGrade: number; maxGrade: number; transmutedGrade: number }>>("/grades/transmutation-table"),

  // Edit request methods
  createEditRequest: (data: { term: string; reason: string; classAssignmentId?: string; gradeLevel?: string; section?: string; subject?: string }) =>
    api.post<{ message: string; request: any }>("/grades/edit-request", data),

  getMyEditRequests: () =>
    api.get<{ requests: any[] }>("/grades/edit-requests"),

  endEditWindow: (id: string) =>
    api.post<{ message: string; request: any }>(`/grades/edit-window/${id}/end`),

  getAdminEditRequests: (status?: string) =>
    api.get<{ requests: any[] }>("/grades/admin/edit-requests", { params: status ? { status } : {} }),

  approveEditRequest: (id: string, hours?: number) =>
    api.post<{ message: string; request: any }>(`/grades/admin/edit-requests/${id}/approve`, { hours }),

  rejectEditRequest: (id: string, reason?: string) =>
    api.post<{ message: string; request: any }>(`/grades/admin/edit-requests/${id}/reject`, { reason }),

  revokeEditRequest: (id: string) =>
    api.post<{ message: string; request: any }>(`/grades/admin/edit-requests/${id}/revoke`),

  // AIMS integration methods
  getAimsScores: (classAssignmentId: string, term: string) =>
    api.get<AimsScoresResponse>(`/grades/aims-scores/${classAssignmentId}`, { params: { term } }),

  linkAims: (classAssignmentId: string, aimsCourseId: string) =>
    api.post<{ success: boolean; warnings: string[]; syncedScores?: number }>(
      `/grades/aims-link/${classAssignmentId}`,
      { aimsCourseId },
    ),

  unlinkAims: (classAssignmentId: string) =>
    api.delete<{ success: boolean }>(`/grades/aims-link/${classAssignmentId}`),

  importAims: (classAssignmentId: string, term: string, assessmentIds?: string[]) =>
    api.post<{
      savedCount: number;
      skipped: { finalized: number; notFound: number; alreadyImported: number; archived: number };
      importedAssessments: string[];
      qaSkippedOccupied: number;
      overCapacity: { assessmentIds: string[]; ww: number; pt: number };
      reason?: "no_staging_rows";
    }>(
      `/grades/aims-import/${classAssignmentId}`,
      { term, assessmentIds },
    ),

  getAimsCourses: (classAssignmentId?: string) =>
    api.get<{ courses: AimsCourseSummary[]; scope: "teacher" | "school" | "none"; suggestedCourseId: string | null }>(
      "/grades/aims-courses",
      classAssignmentId ? { params: { classAssignmentId } } : undefined,
    ),

  syncAims: (classAssignmentId: string) =>
    api.post<{ status: 'ok' | 'offline'; scoresUpserted: number; unmatchedCount: number }>(
      `/grades/aims-sync/${classAssignmentId}`,
    ),

  getAimsChanges: (classAssignmentId: string, term: string) =>
    api.get<AimsChangesResponse>(`/grades/aims-changes/${classAssignmentId}`, { params: { term } }),

  resyncAims: (
    classAssignmentId: string,
    term: string,
    changes: Array<{ studentId: string; assessmentId: string }>,
  ) =>
    api.post<AimsResyncResult>(`/grades/aims-resync/${classAssignmentId}`, { term, changes }),

  // E-Class-Record Excel exchange
  ecrImport: (classAssignmentId: string, term: string, file: File, dryRun: boolean) => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("term", term);
    fd.append("dryRun", String(dryRun));
    return api.post<EcrImportReport>(`/grades/ecr-import/${classAssignmentId}`, fd, {
      headers: { "Content-Type": "multipart/form-data" },
    });
  },

  ecrExport: (classAssignmentId: string, term: string) =>
    api.get(`/grades/ecr-export/${classAssignmentId}`, { params: { term }, responseType: "blob" }),

  ecrExportAllTerms: (classAssignmentId: string) =>
    api.get(`/grades/ecr-export/${classAssignmentId}`, { params: { term: "ALL" }, responseType: "blob" }),

  ecrSync: (classAssignmentId: string) =>
    api.get<EcrSyncStatus>(`/grades/ecr-sync/${classAssignmentId}`),
};

// AIMS named types (P2-10: single source of truth)
export interface AimsAssessmentInfo {
  assessmentId: string;
  title: string;
  type: string;
  category: string;
  maxPoints: number;
}

export interface AimsRowScore {
  assessmentId: string;
  pointsEarned: number;
  maxPoints: number;
  score: number;
  isRemedial: boolean;
  attemptNumber: number;
  gradedAt: string | null;
  importedAt: string | null;
}

export interface AimsUnmatchedStudent {
  enrollproId: number | null;
  studentName: string;
  studentEmail: string | null;
}

export interface AimsCourseInfo {
  id: string;
  name: string;
  code: string;
  subject: string;
  gradeLevel: string;
  sectionName: string;
  schoolYear: string;
}

export interface AimsScoresResponse {
  linked: boolean;
  course: AimsCourseInfo | null;
  weights: { ww: number; pt: number } | null;
  lastSyncedAt: string | null;
  aimsOffline: boolean;
  unmatchedStudents: AimsUnmatchedStudent[];
  assessments: AimsAssessmentInfo[];
  rows: {
    studentId: string;
    scores: AimsRowScore[];
  }[];
  warnings: string[];
  pendingUpdates: number;
  /** Assessments at least one learner still needs imported (ledger-derived). */
  pendingAssessmentCount: number;
  /** Assessments that cannot fit the WW/PT column caps. */
  overCapacityAssessmentIds: string[];
  assessmentCapacity: { ww: number; pt: number };
}

export interface AimsScoreDiffSide {
  pointsEarned: number;
  maxPoints: number;
  attemptNumber: number;
  gradedAt: string | null;
}

export interface AimsDriftChange {
  studentId: string;
  studentName: string;
  assessmentId: string;
  assessmentTitle: string;
  category: string;
  type: string;
  term: string;
  importedTerm: string | null;
  kind: "changed" | "term_moved";
  previous: AimsScoreDiffSide | null;
  current: AimsScoreDiffSide;
  ledgerValue: number | null;
  teacherEdited: boolean;
  blockReason: string | null;
}

export interface AimsChangesResponse {
  linked: boolean;
  term: string;
  checkedAt: string;
  lastSyncedAt: string | null;
  changes: AimsDriftChange[];
}

export interface AimsResyncResult {
  appliedCount: number;
  updatedStudents: number;
  skipped: Array<{ studentId: string; assessmentId: string; reason: string }>;
}

export interface AimsCourseMatchInfo {
  score: number;
  subjectMatched: boolean;
  schoolYearMatched: boolean;
  sectionMatched: boolean;
  gradeLevelMatched: boolean;
}

export interface AimsCourseSummary {
  id: string;
  name: string;
  code: string;
  subject: string;
  gradeLevel: string;
  sectionName: string;
  schoolYear: string;
  archived: boolean;
  teacherEmail?: string | null;
  teacherName?: string | null;
  teacherUsername?: string | null;
  studentCount?: number;
  match?: AimsCourseMatchInfo;
}

// E-Class-Record Excel exchange
export interface EcrImportReport {
  matched: number;
  savedCount: number;
  unmatched: string[];
  emptySkipped: number;
  specialSkipped: string[];
  overwrittenCount: number;
  warnings: string[];
  lastSyncedAt: string | null;
}

export interface EcrSyncStatus {
  T1: string | null;
  T2: string | null;
  T3: string | null;
}

// Advisory API
export interface AdvisoryStudent {
  id: string;
  lrn: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  suffix?: string;
  gender?: string;
  birthDate?: string;
  address?: string;
  guardianName?: string;
  guardianContact?: string;
  fatherName?: string;
  motherName?: string;
  rank?: number;
}

export interface AdvisorySubject {
  id: string;
  code: string;
  name: string;
  type: string;
  teacher: string;
}

export interface AdvisoryData {
  hasAdvisory: boolean;
  message?: string;
  teacher: {
    id: string;
    name: string;
    employeeId: string;
  };
  section?: {
    id: string;
    name: string;
    gradeLevel: string;
    schoolYear: string;
    adviserInheritedFromName?: string | null;
    adviserInheritedFromEmployeeId?: string | null;
    adviserInheritedAt?: string | null;
  };
  students?: AdvisoryStudent[];
  stats?: {
    totalStudents: number;
    maleCount: number;
    femaleCount: number;
  };
  subjects?: AdvisorySubject[];
}

export type ObservedValueRating = "AO" | "SO" | "RO" | "NO";

export interface ObservedValueBehavior {
  code: string;
  statement: string;
}

export interface ObservedValueGroup {
  coreValue: string;
  behaviors: ObservedValueBehavior[];
}

export interface ObservedValueStudent {
  id: string;
  lrn: string;
  name: string;
  ratings: Record<string, ObservedValueRating>;
  markedCount: number;
  totalCount: number;
}

export interface AdvisoryObservedValuesData {
  schoolYear: string;
  term: Sf9Term;
  termLabel: string;
  isLocked: boolean;
  ratings: ObservedValueRating[];
  groups: ObservedValueGroup[];
  students: ObservedValueStudent[];
}

export interface QuarterGrade {
  writtenWorkPS: number | null;
  perfTaskPS: number | null;
  quarterlyAssessPS: number | null;
  initialGrade: number | null;
  quarterlyGrade: number | null;
  qualitativeDescriptor?: string | null;
}

export interface SubjectGrade {
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  subjectType: string;
  teacher: string;
  grades: {
    T1: QuarterGrade | null;
    T2: QuarterGrade | null;
    T3: QuarterGrade | null;
  };
  finalGrade: number | null;
  remarks: string | null;
}

export interface StudentGradeProfile {
  /** False when the teacher only teaches a subject in the section (not the adviser). */
  isAdviser?: boolean;
  student: {
    id: string;
    lrn: string;
    firstName: string;
    middleName?: string;
    lastName: string;
    suffix?: string;
    gender?: string;
    birthDate?: string;
    address?: string;
    guardianName?: string;
    guardianContact?: string;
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
  };
  enrollment: {
    sectionName: string;
    gradeLevel: string;
    schoolYear: string;
    status: string;
  };
  subjectGrades: SubjectGrade[];
  summary: {
    generalAverage: number | null;
    honors: string | null;
    promotionStatus: string | null;
    totalSubjects: number;
    completedSubjects: number;
  };
}

export interface AdvisorySummary {
  hasAdvisory: boolean;
  section?: {
    id: string;
    name: string;
    gradeLevel: string;
    schoolYear: string;
  };
  rankings?: {
    studentId: string;
    name: string;
    lrn: string;
    gender?: string;
    average: number | null;
    gradedSubjects: number;
    totalSubjects: number;
    rank: number | null;
    honors: string | null;
  }[];
  stats?: {
    totalStudents: number;
    gradedStudents: number;
    withHonors: number;
    passingRate: number;
  };
}

export const advisoryApi = {
  getMyAdvisory: () => api.get<AdvisoryData>("/advisory/my-advisory"),
  syncFromEnrollPro: () => api.post("/advisory/sync"),


  getStudentGrades: (studentId: string, schoolYear?: string) =>
    api.get<StudentGradeProfile>(`/advisory/student/${studentId}/grades`, {
      params: schoolYear ? { schoolYear } : {},
    }),

  getAdvisorySummary: () => api.get<AdvisorySummary>("/advisory/summary"),

  getObservedValues: (params: { term: Sf9Term }) =>
    api.get<AdvisoryObservedValuesData>("/advisory/observed-values", { params }),

  saveObservedValues: (
    studentId: string,
    data: {
      term: Sf9Term;
      values: Array<{ behaviorCode: string; rating: ObservedValueRating }>;
    },
  ) => api.put<{ message: string; values: Array<{ behaviorCode: string; rating: ObservedValueRating }> }>(
    `/advisory/observed-values/${studentId}`,
    data,
  ),

  getSf9Section: (params?: { term?: Sf9Term }) =>
    api.get<Sf9BatchResponse>("/advisory/sf9", { params }),

  getStudentSf9: (studentId: string, params?: { term?: Sf9Term }) =>
    api.get<Sf9Payload>(`/advisory/sf9/${studentId}`, { params }),
};

// Registrar API Types
export interface RegistrarDashboard {
  currentSchoolYear: string;
  stats: {
    totalStudents: number;
    totalStudentsSource: "enrollpro-realtime" | "smart-db-fallback";
    localTotalStudents: number;
    totalSections: number;
    maleCount: number;
    femaleCount: number;
    gradeStats: {
      GRADE_7: number;
      GRADE_8: number;
      GRADE_9: number;
      GRADE_10: number;
    };
    activeStudents: number;
    droppedStudents: number;
    transferredStudents: number;
    pendingStudents: number;
    transfereeStudents?: number;
    incompleteTransferees?: number;
  };
  sections: {
    id: string;
    name: string;
    gradeLevel: string;
    studentCount: number;
    adviser: string | null;
  }[];
  /** Active enrollment per school year (oldest → newest), real series for the Active Students trend. */
  enrollmentTrend?: { label: string; count: number }[];
  /** Transferee arrivals bucketed by week within the current school year. */
  transfereeWeekly?: { label: string; count: number }[];
  sync: {
    running: boolean;
    lastSyncedAt: string | null;
    minutesSinceLastSync: number | null;
    isStale: boolean;
    status: "fresh" | "stale" | "never";
    partial?: boolean;
    partialReason?: string | null;
  };
  dataCompleteness: {
    missingBirthDate: number;
    missingLrn: number;
    totalIssues: number;
  };
  gradePerformance: {
    term: string;
    overallPassingRate: number;
    overallAvgGrade: number;
    totalGraded: number;
    totalPassing: number;
    totalFailing: number;
    failingStudents: Array<{
      studentName: string;
      sectionName: string;
      gradeLevel: string;
      average: number;
      failingSubjects: number;
      totalSubjects: number;
    }>;
    bySection: Array<{
      sectionId: string;
      sectionName: string;
      gradeLevel: string;
      avgGrade: number | null;
      passingRate: number;
      totalStudents: number;
      failingCount: number;
      failingStudents: Array<{ studentName: string; average: number; failingSubjects: number; totalSubjects: number }>;
    }>;
  };
}

export interface SchoolYear {
  id: string;
  year: string;
  isCurrent: boolean;
}

export interface RegistrarStudent {
  id: string;
  enrollmentId: string;
  lrn: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  suffix?: string;
  gender?: string;
  birthDate?: string;
  address?: string;
  guardianName?: string;
  guardianContact?: string;
  gradeLevel: string;
  sectionId: string;
  sectionName: string;
  program?: string | null;
  schoolYear: string;
  status: string;
  dropOutDate?: string | null;
  dropOutReason?: string | null;
  exitReason?: string | null;
  exitEffectiveDate?: string | null;
  transferOutDate?: string | null;
  transferInDate?: string | null;
  adviser?: string | null;
}

export interface RegistrarSyncStatus {
  running: boolean;
  lastSyncedAt: string | null;
  minutesSinceLastSync: number | null;
  isStale: boolean;
  status: "fresh" | "stale" | "never";
  cycleCount?: number;
}

// Transferee types
export type Sf9EligibilityStatus = "PROMOTED" | "CONDITIONALLY_PROMOTED" | "RETAINED";

export interface TransfereeRow {
  enrollmentId: string;
  studentId: string;
  schoolYear?: string;
  lrn: string;
  studentName: string;
  section: { id: string; name: string; gradeLevel: string };
  transferInDate: string | null;
  birthDate: string | null;
  gender: string | null;
  details: {
    previousSchool: string | null;
    lastGradeCompleted: string | null;
    transferCertNo: string | null;
    originatingSchoolId: string | null;
    previousGenAve: number | null;
  };
  // EnrollPro transferee-details feed (contract v1.1) — feed-sourced signals,
  // not a registrar-verified document audit trail.
  enrollpro: {
    sf9EligibilityStatus: Sf9EligibilityStatus | null;
    conditionalSubjectCodes: string[];
    hasSf9: boolean | null;
    hasPsa: boolean | null;
    isTemporarilyEnrolled: boolean | null;
    detailsSyncedAt: string | null;
  };
  completeness: {
    missingBirthDate: boolean;
    missingGender: boolean;
    missingPreviousSchool: boolean;
    missingTransferCertNo: boolean;
  };
  priorRecords: {
    expectedGradeLevels: string[];
    savedGradeLevels: string[];
    missingGradeLevels: string[];
  };
  matchedBySync: boolean;
}

export interface TransfereesResponse {
  transferees: TransfereeRow[];
  unmatchedFromLastSync: Array<{ lrn: string; reason: string }>;
  schoolYear: string;
  currentSchoolYear?: string;
  availableYears?: Array<{ label: string; count: number }>;
}

export interface TransfereeUpdatePayload {
  previousSchool?: string;
  lastGradeCompleted?: string;
  transferCertNo?: string;
  birthDate?: string;
  gender?: "MALE" | "FEMALE";
  transferInDate?: string;
}

// Prior-school (SF10/SF9) record types — registrar manual entry.
// Display-only; never feeds Grade/promotion/EOSY.
export interface ExternalSubjectTerm {
  label: string;
  value: number;
}

export interface ExternalSubjectInput {
  subjectCode?: string;
  subjectName: string;
  terms?: ExternalSubjectTerm[];
  finalRating?: number;
  remarks?: string;
  isNonPromotional?: boolean;
}

export interface ExternalSchoolRecordPayload {
  schoolYear: string;
  gradeLevel: "GRADE_7" | "GRADE_8" | "GRADE_9" | "GRADE_10";
  schoolName: string;
  schoolId?: string;
  sectionName?: string;
  adviserName?: string;
  generalAverage?: number;
  promotionStatus?: string;
  formType?: "SF10" | "SF9";
  isPartialYear?: boolean;
  ocrRawText?: string;
  source?: "MANUAL" | "SF10_SCAN" | "SF9_SCAN" | "SF10_XLSX";
  subjects: ExternalSubjectInput[];
}

export interface ExternalSubjectRecord {
  id: string;
  recordId: string;
  subjectCode: string | null;
  subjectName: string;
  terms: ExternalSubjectTerm[] | null;
  finalRating: number | null;
  remarks: string | null;
  isNonPromotional: boolean;
  confidence: number | null;
  needsReview: boolean;
}

export interface ExternalSchoolRecord {
  id: string;
  studentId: string;
  schoolYear: string;
  gradeLevel: string;
  schoolName: string;
  schoolId: string | null;
  sectionName: string | null;
  adviserName: string | null;
  generalAverage: number | null;
  promotionStatus: string | null;
  formType: string;
  isPartialYear: boolean;
  source: string;
  ocrRawText: string | null;
  confidence: number | null;
  verifiedById: string | null;
  verifiedAt: string | null;
  locked: boolean;
  subjects: ExternalSubjectRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface ExternalRecordsResponse {
  lrn: string;
  records: ExternalSchoolRecord[];
}

// Batched document-availability index for the registrar Records Vault.
export interface StudentDocumentsIndexEntry {
  sf10: boolean;
  reportCardYears: string[];
  priorRecords: number;
  remedial: boolean;
  attendance: boolean;
}

export interface StudentDocumentsIndexResponse {
  index: Record<string, StudentDocumentsIndexEntry>;
}

// OCR scan of a prior SF10/SF9 photo (nothing persisted server-side).
export interface Sf10ScanSubject {
  subjectName: string;
  terms: Array<{ label: string; value: number }>;
  finalRating: number | null;
  confidence: number;
}

export interface Sf10ScanDraft {
  documentType: "SF10" | "SF9" | "UNKNOWN";
  schoolName: string | null;
  schoolId: string | null;
  schoolYear: string | null;
  gradeLevel: string | null;
  sectionName: string | null;
  adviserName: string | null;
  subjects: Sf10ScanSubject[];
  confidence: number;
  warnings: string[];
}

export interface Sf10ScanResponse {
  draft: Sf10ScanDraft;
  drafts?: Sf10ScanDraft[];
  rawText: string;
  confidence: number;
  reason?: string;
}

export interface SF8Data {
  section: {
    id: string;
    name: string;
    gradeLevel: string;
    schoolYear: string;
    adviser?: string;
  };
  students: {
    id: string;
    lrn: string;
    name: string;
    gender: string;
    birthDate?: string;
    subjectGrades: {
      subjectCode: string;
      subjectName: string;
      T1?: number;
      T2?: number;
      T3?: number;
      final?: number;
      remarks?: string;
    }[];
    generalAverage?: number;
    honors?: string;
    promotionStatus?: string;
  }[];
}

export type Sf9Term = "T1" | "T2" | "T3";
export type Sf9Mode = "SF9" | "TERM_CARD";
export type Sf9TermStatus = "DRAFT" | "FINAL";

export interface Sf9Meta {
  mode: Sf9Mode;
  schoolYear: string;
  generatedAt: string;
  isTemporary: boolean;
  term?: Sf9Term;
  termLabel?: string;
  termStatus?: Sf9TermStatus;
  termStartDate?: string | null;
  termEndDate?: string | null;
  termDatesDerived?: boolean;
}

export interface Sf9StudentInfo {
  id: string;
  lrn: string;
  name: string;
  gender: string;
  birthDate?: string;
  age?: number | null;
  address?: string;
  section: string;
  gradeLevel: string;
  schoolYear: string;
  adviser?: string | null;
}

export interface Sf9SubjectGrade {
  subjectCode: string;
  subjectName: string;
  teacher?: string;
  T1?: number | null;
  T2?: number | null;
  T3?: number | null;
  final?: number | null;
  remarks?: string | null;
}

export interface Sf9TermSubject {
  subjectCode: string;
  subjectName: string;
  teacher?: string;
  grade: number | null;
  remarks: "Passed" | "Failed" | null;
}

export interface Sf9AttendanceData {
  months: {
    key: string;
    label: string;
    schoolDays: number;
    present: number;
    absent: number;
  }[];
  total: { schoolDays: number; present: number; absent: number };
}

export interface Sf9TermAttendance {
  startDate: string | null;
  endDate: string | null;
  schoolDays: number;
  present: number;
  absent: number;
}

export interface Sf9SchoolSettings {
  schoolName: string;
  division: string;
  region: string;
  district: string;
  schoolHeadName: string;
}

export interface Sf9ValueRow {
  code: string;
  coreValue: string;
  statement: string;
  T1?: string | null;
  T2?: string | null;
  T3?: string | null;
}

export interface FullSf9Payload {
  meta: Sf9Meta & { mode: "SF9"; isTemporary: false; term?: never };
  student: Sf9StudentInfo;
  subjectGrades: Sf9SubjectGrade[];
  attendance: Sf9AttendanceData;
  values: Sf9ValueRow[];
  generalAverage?: number | null;
  generalRemarks?: "Passed" | "Failed" | null;
  honors?: string | null;
  promotionStatus?: string | null;
  schoolSettings?: Sf9SchoolSettings;
}

export interface TermCardPayload {
  meta: Sf9Meta & {
    mode: "TERM_CARD";
    isTemporary: true;
    term: Sf9Term;
    termStatus: Sf9TermStatus;
  };
  student: Sf9StudentInfo;
  termSubjects: Sf9TermSubject[];
  termAverage: number | null;
  termAttendance: Sf9TermAttendance | null;
  schoolSettings?: Sf9SchoolSettings;
}

export type Sf9Payload = FullSf9Payload | TermCardPayload;
export type SF9Data = FullSf9Payload;

export interface Sf9SectionInfo {
  id: string;
  name: string;
  gradeLevel: string;
  schoolYear: string;
  adviser: string | null;
  totalStudents: number;
}

export interface Sf9BatchResponse {
  meta: Sf9Meta;
  section: Sf9SectionInfo;
  students: Sf9Payload[];
}

export interface SF2Data {
  section: {
    id: string;
    name: string;
    gradeLevel: string;
    program?: string;
    schoolYear: string;
    adviserName?: string | null;
  };
  schoolSettings?: {
    schoolName: string;
    schoolId: string;
    division: string;
    region: string;
    schoolHeadName: string;
    address?: string;
    district?: string;
  };
  schoolDays: { date: string; dayNum: number; dayLetter: string }[];
  groups: {
    key: "MALE" | "FEMALE" | "OTHER";
    label: string;
    students: {
      studentId: string;
      lrn: string;
      lastName: string;
      firstName: string;
      middleName: string | null;
      gender: string | null;
      marks: Record<string, string>;
      absent: number;
      tardy: number;
      present: number;
      maxConsecutiveAbsent: number;
      remarks: string;
    }[];
  }[];
  dailyPresent: Record<string, number>;
  summary: {
    noOfDaysOfClasses: number;
    enrolmentMale: number;
    enrolmentFemale: number;
    enrolmentTotal: number;
    averageDailyAttendance: number;
    percentageAttendance: number;
    studentsAbsent5Consecutive: number;
  };
  monthLabel: string;
  year: number;
  month: number;
}

export interface SF10Data {
  student: {
    id: string;
    lrn: string;
    name: string;
    firstName?: string;
    lastName?: string;
    middleName?: string;
    nameExtension?: string;
    gender: string;
    birthDate?: string;
    address?: string;
    guardianName?: string;
    guardianContact?: string;
    previousSchool?: string | null;
    lastGradeCompleted?: string | null;
    transferCertNo?: string | null;
    isTransferee?: boolean;
    transferInDate?: string | null;
    elementarySchoolCompleter?: boolean | null;
    elementarySchoolName?: string | null;
    elementaryGeneralAverage?: number | null;
    peptPasser?: boolean | null;
    peptRating?: number | null;
    peptExamDate?: string | null;
    alsAePasser?: boolean | null;
  };
  schoolRecords: {
    schoolYear: string;
    gradeLevel: string;
    section: string;
    school?: string;
    schoolId?: string;
    district?: string;
    division?: string;
    region?: string;
    adviserName?: string;
    transferInDate?: string | null;
    subjectGrades: {
      subjectCode: string;
      subjectName: string;
      T1?: number;
      T2?: number;
      T3?: number;
      final?: number;
      remarks?: string;
    }[];
    generalAverage?: number;
    honors?: string;
    promotionStatus?: string;
    /** Registrar-recorded exit (FIX-05b); null for non-exit years. */
    exitReason?: string | null;
    exitEffectiveDate?: string | null;
    remedialClasses?: {
      learningAreas: string;
      finalRating: string;
      conductedFrom?: string;
      conductedTo?: string;
      remedialClassMark?: string;
      status?: string;
      outcome?: string;
    }[];
  }[];
  schoolSettings?: {
    schoolName?: string;
    schoolId?: string;
    division?: string;
    region?: string;
    district?: string;
    schoolHeadName?: string;
  };
}

export interface Sf10ProfileUpdatePayload {
  birthDate?: string | null;
  gender?: "MALE" | "FEMALE" | null;
  previousSchool?: string | null;
  lastGradeCompleted?: string | null;
  transferCertNo?: string | null;
  transferInDate?: string | null;
  elementarySchoolCompleter?: boolean;
  elementarySchoolName?: string | null;
  elementaryGeneralAverage?: number | null;
  peptPasser?: boolean;
  peptRating?: number | null;
  peptExamDate?: string | null;
  alsAePasser?: boolean;
}

export interface SF5SubjectDetail {
  subjectCode: string;
  subjectName: string;
  finalGrade: number | null;
  termGrades: Record<string, number | null>;
}

export interface SF5Student {
  lrn: string;
  name: string;
  firstName: string;
  lastName: string;
  middleName: string;
  gender: string;
  subjectDetails: SF5SubjectDetail[];
  generalAverage: number | null;
  descriptor: "O" | "VS" | "S" | "FS" | "DNME" | null;
  promotionStatus: "Promoted" | "Conditional" | "Retained" | "No Grades";
  failingSubjects: string[];
  incompleteSubjects: { prevSY: string[]; currentSY: string[] };
  attendance: { present: number; absent: number; late: number; excused: number; total: number };
}

export interface SF5Data {
  section: {
    id: string;
    name: string;
    gradeLevel: string;
    program: string;
    schoolYear: string;
    adviser: string | null;
  };
  students: SF5Student[];
  summary: {
    totalStudents: number;
    promoted: number;
    conditional: number;
    retained: number;
    noGrades: number;
    male: { promoted: number; conditional: number; retained: number; noGrades: number };
    female: { promoted: number; conditional: number; retained: number; noGrades: number };
    descriptors: Record<"O" | "VS" | "S" | "FS" | "DNME", { male: number; female: number; total: number }>;
  };
  schoolSettings: {
    schoolName: string;
    schoolId: string;
    division: string;
    region: string;
    district: string;
    schoolHeadName?: string;
  };
}

export interface Sf6StatusCounts {
  promoted: number;
  conditional: number;
  retained: number;
  noGrades: number;
}

export interface Sf6CountTriple {
  male: number;
  female: number;
  total: number;
}

export interface Sf6Movement {
  dropped: Sf6CountTriple;
  transferred: Sf6CountTriple;
}

export interface Sf6DescriptorCounts {
  male: number;
  female: number;
  total: number;
}

export type Sf6Descriptors = Record<"DNME" | "FS" | "S" | "VS" | "O", Sf6DescriptorCounts>;

export interface Sf6SectionResult {
  sectionId: string;
  sectionName: string;
  gradeLevel: string;
  program: string;
  adviser: string | null;
  totalStudents: number;
  promoted: number;
  conditional: number;
  retained: number;
  dropped: number;
  transferred: number;
  movement: Sf6Movement;
  noGrades: number;
  promotionRate: number;
  male: Sf6StatusCounts;
  female: Sf6StatusCounts;
  descriptors: Sf6Descriptors;
}

export interface Sf6GradeAggregate {
  total: number;
  promoted: number;
  conditional: number;
  retained: number;
  dropped: number;
  transferred: number;
  movement: Sf6Movement;
  noGrades: number;
  male: Sf6StatusCounts;
  female: Sf6StatusCounts;
  descriptors: Sf6Descriptors;
}

export interface Sf6Data {
  schoolYear: string;
  schoolSettings: {
    schoolName: string;
    schoolId: string;
    division: string;
    region: string;
    district: string;
    schoolHeadName?: string;
  };
  sections: Sf6SectionResult[];
  summary: {
    totalStudents: number;
    promoted: number;
    conditional: number;
    retained: number;
    dropped: number;
    transferred: number;
    movement: Sf6Movement;
    noGrades: number;
    gradedStudents: number;
    overallPromotionRate: number;
    male: Sf6StatusCounts;
    female: Sf6StatusCounts;
    descriptors: Sf6Descriptors;
  };
  byGradeLevel: Record<string, Sf6GradeAggregate>;
}

export interface SF1Student {
  index: number;
  lrn: string;
  lastName: string;
  firstName: string;
  middleName?: string;
  suffix?: string;
  birthDate?: string;
  ageAsOfJune?: number;
  gender: string;
  birthPlace?: string;
  motherTongue?: string;
  ipCommunity?: string;
  religion?: string;
  address: {
    houseStreet?: string;
    barangay?: string;
    municipality?: string;
    province?: string;
  };
  fatherName?: string;
  motherName?: string;
  guardianName?: string;
  guardianRelationship?: string;
  guardianContact?: string;
  remarks?: string[];
  /** Additive (FIX-05b): set on a deceased row that stays on the register. */
  enrollmentStatus?: string;
  exitReason?: string | null;
  exitEffectiveDate?: string | null;
}

export interface SF1Data {
  section: {
    id: string;
    name: string;
    gradeLevel: string;
    schoolYear: string;
    adviserName?: string;
  };
  schoolSettings?: {
    schoolName?: string;
    schoolId?: string;
    division?: string;
    region?: string;
    district?: string;
  };
  students: SF1Student[];
  summary: {
    maleCount: number;
    femaleCount: number;
    totalCount: number;
  };
  source: string;
}

export type GradeEditRequestStatus =
  | "PENDING"
  | "APPROVED"
  | "REJECTED"
  | "EXPIRED"
  | "WINDOW_OPEN"
  | "REFINALIZED"
  | "DECLINED";

export type CorrectionDisplayStatus =
  | "APPROVED"
  | "WINDOW_OPEN"
  | "EXPIRED"
  | "REFINALIZED"
  | "DECLINED";

export interface CorrectionWindowItem {
  id: string;
  teacherId: string;
  teacherName: string;
  schoolYear: string;
  term: string;
  classAssignmentId: string | null;
  section: string | null;
  subject: string | null;
  gradeLevel: string | null;
  reason: string;
  status: GradeEditRequestStatus;
  displayStatus: CorrectionDisplayStatus;
  approvedByName: string | null;
  approvedHours: number | null;
  expiresAt: string | null;
  windowOpenedAt: string | null;
  windowClosedAt: string | null;
  refinalizedAt: string | null;
  refinalizedByName: string | null;
  declineReason: string | null;
  unfinalizedGradeCount: number;
  minutesRemaining: number | null;
  createdAt: string;
}

export interface CorrectionSummary {
  awaitingWindow: number;
  windowOpen: number;
  needsRefinalization: number;
  total: number;
}

export interface CorrectionReviewChange {
  field: string;
  label: string;
  category: string | null;
  kind: "input" | "computed" | "record";
  details: string[];
}

export interface CorrectionReviewStudent {
  studentId: string;
  studentName: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  changedFields: string[];
  changes: CorrectionReviewChange[];
}

export interface CorrectionReviewResponse {
  request: CorrectionWindowItem;
  students: CorrectionReviewStudent[];
  changedCount: number;
  unchangedCount: number;
  changedCategories: string[];
  reasonCategories: string[];
  outsideReasonCategories: string[];
}

export const registrarApi = {
  getDashboard: () => api.get<RegistrarDashboard>("/registrar/dashboard"),

  getEditRequests: (params?: { schoolYear?: string; includeClosed?: boolean }) =>
    api.get<{ schoolYear: string; items: CorrectionWindowItem[]; summary: CorrectionSummary }>(
      "/registrar/edit-requests",
      { params },
    ),

  getEditRequestSummary: (schoolYear?: string) =>
    api.get<{ schoolYear: string } & CorrectionSummary>("/registrar/edit-requests/summary", {
      params: schoolYear ? { schoolYear } : {},
    }),

  openEditWindow: (id: string) =>
    api.post<{ message: string; request: CorrectionWindowItem }>(
      `/registrar/edit-requests/${id}/open-window`,
    ),

  closeEditWindow: (id: string) =>
    api.post<{ message: string; request: CorrectionWindowItem }>(
      `/registrar/edit-requests/${id}/close-window`,
    ),

  declineEditWindow: (id: string, reason?: string) =>
    api.post<{ message: string; request: CorrectionWindowItem }>(
      `/registrar/edit-requests/${id}/decline`,
      { reason },
    ),

  refinalizeEditWindow: (id: string) =>
    api.post<{ message: string; request: CorrectionWindowItem }>(
      `/registrar/edit-requests/${id}/refinalize`,
    ),

  reviewEditWindow: (id: string) =>
    api.get<CorrectionReviewResponse>(`/registrar/edit-requests/${id}/review`),


  getRolloverStatus: () =>
    api.get<{
      currentSY: { id: string; label: string; status: string } | null;
      previousYear: { id: string; label: string; status: string } | null;
      unfinalizedCount: number;
      unfinalizedSections: Array<{ sectionId: string; sectionName: string; gradeLevel: string; draftBlockerCount: number }>;
      snapshotGapCount: number;
      snapshotGapSections: Array<{ sectionId: string; sectionName: string; finalizedCount: number; snapshotCount: number }>;
      remedialBlockCount: number;
      remedialBlockStudents: Array<{ lrn: string; name: string; grade: string; section: string; pendingSubjects: string[] }>;
      canArchive: boolean;
    }>("/registrar/rollover-status"),

  getSyncStatus: () => api.get<RegistrarSyncStatus>("/registrar/sync/status"),

  runSync: () => api.post<{ message: string }>("/registrar/sync/run", {}),

  getSchoolYears: () => api.get<{ schoolYears: string[]; activeSchoolYear: string | null }>("/registrar/school-years"),

  getStudents: (params?: { schoolYear?: string; gradeLevel?: string; sectionId?: string; search?: string; includeInactive?: boolean }) =>
    api.get<{
      students: RegistrarStudent[];
      sections: Section[];
      stats: {
        total: number;
        byGrade: Record<string, number>;
        byGender: { male: number; female: number };
        dataCompleteness: { missingBirthDate: number; missingLrn: number; totalIssues: number };
      };
      statusCounts: { enrolled: number; dropped: number; transferred: number };
      schoolYear: string;
      source?: "smart-db-fallback";
    }>("/registrar/students", { params }),

  getStudent: (studentId: string) =>
    api.get<{ student: RegistrarStudent }>(`/registrar/student/${studentId}`),

  getAlumni: (params?: { search?: string; gradeLevel?: string; status?: string; limit?: number; offset?: number }) =>
    api.get<{
      students: Array<{
        id: string;
        enrollmentId: string;
        lrn: string;
        firstName: string;
        middleName: string | null;
        lastName: string;
        suffix: string | null;
        gender: string | null;
        lastGradeLevel: string;
        lastSection: string;
        lastSchoolYear: string;
        lastProgram: string;
        enrollmentStatus: string;
        dropOutDate?: string | null;
        dropOutReason?: string | null;
        exitReason?: string | null;
        exitEffectiveDate?: string | null;
        transferOutDate?: string | null;
      }>;
      total: number;
    }>("/registrar/alumni", { params }),

  updateEnrollmentStatus: (
    enrollmentId: string,
    status: string,
    exit?: { exitReason: "DECEASED"; exitEffectiveDate: string },
  ) =>
    api.put<{ enrollment: any }>(`/registrar/enrollment/${enrollmentId}/status`, {
      status,
      ...(exit ?? {}),
    }),

  getSF8: (sectionId: string, schoolYear: string) =>
    api.get<SF8Data>("/registrar/forms/sf8", { params: { sectionId, schoolYear } }),

  getSF9: (studentId: string, schoolYear: string) =>
    api.get<SF9Data>(`/registrar/forms/sf9/${studentId}`, { params: { schoolYear } }),

  getSF10: (studentId: string) =>
    api.get<SF10Data>(`/registrar/forms/sf10/${studentId}`),

  updateSf10Profile: (studentId: string, data: Sf10ProfileUpdatePayload) =>
    api.patch<{ message: string }>(`/registrar/students/${studentId}/sf10-profile`, data),

  getSF5: (sectionId: string, schoolYear?: string) =>
    api.get<SF5Data>(`/registrar/forms/sf5/${sectionId}`, { params: { schoolYear } }),

  exportSF5: (sectionId: string, schoolYear?: string) =>
    api.get(`/registrar/export/sf5/${sectionId}`, {
      params: { schoolYear },
      responseType: "blob",
    }),

  getSF1Data: (sectionId: string, schoolYear: string) =>
    api.get(`/registrar/forms/sf1/${sectionId}`, { params: { schoolYear } }),

  exportSF1: (sectionId: string, schoolYear: string) =>
    api.get(`/registrar/export/sf1/${sectionId}`, { params: { schoolYear }, responseType: "blob" }),

  getSF6: (schoolYear?: string) =>
    api.get<Sf6Data>("/registrar/forms/sf6", { params: { schoolYear } }),

  getSF1: (sectionId: string, schoolYear?: string) =>
    api.get<SF1Data>(`/registrar/forms/sf1/${sectionId}`, { params: { schoolYear } }),

  getSF2: (sectionId: string, month: number, year: number) =>
    api.get<{ success: boolean; data: SF2Data }>(`/attendance/sf2/${sectionId}`, { params: { month, year } }),

  getSections: (params?: { schoolYear?: string; gradeLevel?: string }) =>
    api.get<Section[]>("/registrar/sections", { params }),

  // Remedial
  getRemedialPending: (params?: { page?: number; limit?: number; schoolYear?: string; gradeLevel?: string }) =>
    api.get("/registrar/remedial/pending", { params }),

  getRemedialHistory: (params?: { schoolYear?: string; page?: number; limit?: number }) =>
    api.get("/registrar/remedial/history", { params }),

  updateRemedialRow: (id: string, data: { remedialMark?: number; conductedFrom?: string; conductedTo?: string }) =>
    api.patch(`/registrar/remedial/${id}`, data),

  completeRemedial: (enrollmentId: string, opts?: { retentionOverride?: boolean; conductedFrom?: string; conductedTo?: string; cycleSchoolYear?: string }) =>
    api.post(`/registrar/remedial/${enrollmentId}/complete`, opts ?? {}),

  syncRemedialFromEnrollPro: (schoolYear?: string) =>
    api.post("/registrar/remedial/sync-from-enrollpro", { schoolYear }),

  deferRemedialCycles: (schoolYear?: string, studentIds?: string[]) =>
    api.post("/registrar/remedial/defer", { schoolYear, studentIds }),

  getRemedialCertificate: (enrollmentId: string) =>
    api.get(`/registrar/remedial/${enrollmentId}/certificate`),

  // Section Roster (Phase 1)
  getSectionRoster: (sectionId: number) =>
    api.get(`/registrar/section-roster/${sectionId}`),

  // EOSY (Phase 2)
  getEosySchoolYears: () =>
    api.get("/registrar/eosy/school-years"),

  getEosySections: (schoolYearId?: number, force?: boolean) =>
    api.get("/registrar/eosy/sections", {
      params: { ...(schoolYearId ? { schoolYearId } : {}), ...(force ? { force: 1 } : {}) },
    }),

  getEosySectionRecords: (sectionId: number, force?: boolean) =>
    api.get(`/registrar/eosy/sections/${sectionId}/records`, { params: force ? { force: 1 } : {} }),

  getEosySF5: (sectionId: number) =>
    api.get(`/registrar/eosy/sections/${sectionId}/sf5`),

  getEosySF6: (schoolYearId?: number) =>
    api.get("/registrar/eosy/sf6", { params: schoolYearId ? { schoolYearId } : {} }),

  getEosyPromotionStatus: (sectionId: string, schoolYear: string) =>
    api.get(`/registrar/eosy/promotion-status/${sectionId}`, { params: { schoolYear } }),

  finalizeEosySection: (sectionId: string, schoolYear: string) =>
    api.post("/registrar/eosy/finalize", { sectionId, schoolYear }),

  unfinalizeEosySection: (sectionId: string, schoolYear: string, force = false) =>
    api.post("/registrar/eosy/unfinalize", { sectionId, schoolYear, force }),

  unfinalizeAllEosySections: (schoolYear: string) =>
    api.post<{
      message: string;
      schoolYear: string;
      targeted: number;
      unfinalized: number;
      blocked: Array<{ sectionId: string; sectionName: string; completedCount: number }>;
      deletedSnapshots: number;
      deletedRemedial: number;
    }>("/registrar/eosy/unfinalize-all", { schoolYear }),

  getFinalizeStatusAll: (sectionId: string, schoolYear?: string) =>
    api.get<{ sectionId: string; subjects: TermFinalizeStatusSubject[] }>(
      `/registrar/finalize-status-all/${sectionId}`,
      { params: schoolYear ? { schoolYear } : {} },
    ),

  // Term-end finalization (separate from EOSY)
  getTermFinalization: (params?: { schoolYear?: string; term?: string }) =>
    api.get<TermFinalizationOverview>("/registrar/term-finalization", { params }),

  getStudentTermGrades: (
    sectionId: string,
    term: string,
    schoolYear: string,
    opts?: { includeInactive?: boolean; mergeRotations?: boolean },
  ) =>
    api.get<TermGradesResponse>(`/registrar/student-grades/${sectionId}/${term}`, {
      params: {
        schoolYear,
        ...(opts?.includeInactive ? { includeInactive: 1 } : {}),
        ...(opts?.mergeRotations === false ? { mergeRotations: 0 } : {}),
      },
    }),

  finalizeTerm: (data: {
    sectionId: string;
    term: string;
    schoolYear: string;
    subjectIds?: string[];
  }) => api.post<TermFinalizationActionResponse>("/registrar/term-finalization/finalize", data),

  unfinalizeTerm: (data: {
    sectionId: string;
    term: string;
    schoolYear: string;
    subjectIds?: string[];
  }) => api.post<TermFinalizationActionResponse>("/registrar/term-finalization/unfinalize", data),

  finalizeGrades: (sectionId: string, term: string, subjectId: string) =>
    api.post<{ message: string; finalizedCount: number; sectionId: string; term: string; subjectId: string }>(
      "/registrar/finalize-grades",
      { sectionId, term, subjectId },
    ),

  unfinalizeGrades: (sectionId: string, term: string, subjectId: string) =>
    api.post<{ message: string; unfinalizedCount: number }>(
      "/registrar/unfinalize-grades",
      { sectionId, term, subjectId },
    ),

  getEosyUnfinalizedSections: (schoolYear: string) =>
    api.get("/registrar/eosy/unfinalized-sections", { params: { schoolYear } }),

  getEosyFinalizationStatus: (schoolYear: string) =>
    api.get<EosyFinalizationOverview>("/registrar/eosy/finalization-status", {
      params: { schoolYear },
    }),

  exportYearBackup: (schoolYear: string) =>
    api.get("/registrar/export/year-backup", { params: { schoolYear }, responseType: "blob" }),

  triggerSync: () =>
    api.post<{ message: string }>("/registrar/sync-enrollpro"),

  syncInactiveStudents: () =>
    api.post<{ message: string; fetched: number; inactive: number; upserted: number }>("/registrar/sync-inactive-students"),

  // Transferees
  getTransferees: (params?: { schoolYear?: string }) =>
    api.get<TransfereesResponse>("/registrar/transferees", { params }),

  updateTransferee: (enrollmentId: string, data: TransfereeUpdatePayload) =>
    api.patch<{ message: string }>(`/registrar/transferees/${enrollmentId}`, data),

  tagTransferee: (enrollmentId: string, data: { transferInDate?: string; reason?: string }) =>
    api.post<{ message: string; enrollment: any }>(`/registrar/transferees/${enrollmentId}/tag`, data),

  // Prior-school (SF10/SF9) records — manual entry
  getExternalRecords: (studentId: string) =>
    api.get<ExternalRecordsResponse>(`/registrar/students/${studentId}/external-records`),

  getDocumentsIndex: (studentIds: string[]) =>
    api.post<StudentDocumentsIndexResponse>("/registrar/students/documents-index", { studentIds }),

  createExternalRecord: (studentId: string, data: ExternalSchoolRecordPayload) =>
    api.post<{ message: string; record: ExternalSchoolRecord }>(
      `/registrar/students/${studentId}/external-records`,
      data
    ),

  updateExternalRecord: (id: string, data: Partial<ExternalSchoolRecordPayload>) =>
    api.patch<{ message: string }>(`/registrar/external-records/${id}`, data),

  deleteExternalRecord: (id: string) =>
    api.delete<{ message: string }>(`/registrar/external-records/${id}`),

  setExternalRecordLock: (id: string, locked: boolean) =>
    api.patch<{ message: string }>(`/registrar/external-records/${id}/lock`, { locked }),

  scanSf10: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return api.post<Sf10ScanResponse>("/registrar/external-records/scan", form);
  },
};

// ============================================
// SCHEDULE API (ATLAS term-aware published + §8A draft contracts)
// ============================================
export interface ScheduleTermInfo {
  order: number;
  identity: string;
  displayLabel: string;
}

export interface ScheduleEventShift {
  label: string | null;
  startTime: string | null;
  endTime: string | null;
}

export interface ScheduleSpecialEventScope {
  appliesToAll: boolean;
  gradeLevels: number[];
  programTypes: string[];
  shift: ScheduleEventShift | null;
  note: string | null;
}

export interface ScheduleShiftWindow {
  gradeLevel: number | null;
  programType: string | null;
  startTime: string;
  endTime: string;
}

export interface ScheduleSpecialEvent {
  eventName: string;
  startTime: string;
  endTime: string;
  dayOfWeek: string | null;
  days: string[];
  eventType: string | null;
  eventId: string | null;
  scope: ScheduleSpecialEventScope | null;
  termIndex: number | null;
}

export interface ScheduleTimeSlot {
  startTime: string;
  endTime: string;
}

export interface ScheduleMeta {
  revisionMarker: string | null;
  revisionId: number | null;
  appliedRevisionIds: number[];
  publishedAt: string | null;
  generatedAt: string | null;
  snapshotState: string | null;
  snapshotGaps: string[];
  isHistorical: boolean;
  isActiveSchoolYear: boolean | null;
  conflict: string | null;
  syncedAt: string | null;
  shiftWindows: ScheduleShiftWindow[];
}

export interface ScheduleEntryDto {
  id: string;
  day: string;
  startTime: string;
  endTime: string;
  roomId: number | null;
  termIndex: number | null;
  roomLabel: string | null;
  roomBuilding: string | null;
  subject: { id: string; code: string; name: string };
  section: { id: string; name: string; gradeLevel: string; program: string };
  /** Set when the logged-in teacher is only covering this class (owner on leave). */
  coverFor?: { teacherId: string; teacherName: string | null } | null;
}

export interface ScheduleDataDto {
  schoolYear: string;
  entries: ScheduleEntryDto[];
  byDay: Record<string, ScheduleEntryDto[]>;
  count: number;
  hiddenCount: number;
  hiddenGradeLevels: string[];
  requestedTermIndex: number | null;
  activeTermIndex: number | null;
  terms: ScheduleTermInfo[];
  specialEvents: ScheduleSpecialEvent[];
  timeSlots: ScheduleTimeSlot[];
  meta: ScheduleMeta;
  syncTriggered?: boolean;
}

export interface DraftScheduleEntryDto {
  entryId: string | null;
  facultyId: number | null;
  sectionId: number | null;
  subjectId: number | null;
  roomId: number | null;
  day: string;
  startTime: string;
  endTime: string;
  durationMinutes: number | null;
  termIndex: number | null;
  subjectLabel: string | null;
  sectionLabel: string | null;
  roomLabel: string | null;
  facultyLabel: string | null;
  subjectSmartId: string | null;
  sectionSmartId: string | null;
  sectionGradeLevel: string | null;
  unmapped: string[];
}

export type DraftScheduleResponse =
  | {
      status: "shared";
      schoolYear: string;
      termIndex: number | null;
      termScope: string | null;
      terms: ScheduleTermInfo[];
      runId: number | null;
      runStatus: string | null;
      draftSharedWithTeachers: boolean;
      inputFingerprint: string | null;
      inputStateStatus: string | null;
      draftMarker: string | null;
      draftVersion: number | null;
      lastEditedAt: string | null;
      publishedRevisionId: number | null;
      entries: DraftScheduleEntryDto[];
      unassignedItems: unknown[];
      finishedAt: string | null;
      createdAt: string | null;
    }
  | {
      status: "not_shared";
      schoolYear: string;
      reason: string | null;
      terms: ScheduleTermInfo[];
      entries: DraftScheduleEntryDto[];
      unassignedItems: unknown[];
    }
  | {
      status: "unavailable";
      schoolYear: string;
      reason: string | null;
      terms: ScheduleTermInfo[];
      entries: DraftScheduleEntryDto[];
      unassignedItems: unknown[];
    };

export const scheduleApi = {
  getMySchedule: (termIndex?: number) =>
    api.get<ScheduleDataDto>("/integration/schedule", {
      params: termIndex != null ? { termIndex } : {},
    }),
  refreshSchedule: () => api.post<ScheduleDataDto>("/integration/schedule/refresh"),
  getMyDraft: (termIndex?: number) =>
    api.get<DraftScheduleResponse>("/integration/schedule/draft", {
      params: termIndex != null ? { termIndex } : {},
    }),
};

// ============================================
// ADMIN API
// ============================================

export interface AdminDashboardStats {
  totalUsers: number;
  totalTeachers: number;
  totalStudents: number;
  studentCountSchoolYear?: string | null;
  totalAdmins: number;
  totalRegistrars: number;
  activeUsers: number;
  todayLogins: number;
}

export interface AdminAuditLog {
  id: string;
  action: "create" | "update" | "delete" | "login" | "logout" | "config" | "view" | "export";
  user: string;
  userRole: string;
  userId?: string | null;
  /** Employee ID (User.username) of the actor, when resolvable. */
  username?: string | null;
  target: string;
  targetType: string;
  targetId?: string | null;
  details: string;
  ipAddress?: string;
  browser?: string;
  os?: string;
  deviceType?: string;
  network?: string;
  outcome?: string;
  requestMethod?: string;
  requestPath?: string;
  userAgent?: string;
  metadata?: unknown;
  severity: "info" | "warning" | "critical";
  timestamp: string;
  date: string;
  createdAt?: string;
}

export interface AdminDashboard {
  stats: AdminDashboardStats;
  recentLogs: AdminAuditLog[];
  systemStatus: {
    database: string;
    lastBackup: string;
    uptime: string;
    overall?: string;
    syncStatus?: "fresh" | "stale" | "never";
    lastSyncAt?: string | null;
    minutesSinceLastSync?: number | null;
    partial?: boolean;
    partialReason?: string | null;
    integrationsChecked?: boolean;
  };
  attention?: {
    pendingEditRequests: number;
    unfinalizedCount: number;
    unfinalizedSections: Array<{ sectionId: string; sectionName: string; gradeLevel: string; draftBlockerCount: number }>;
    previousYearLabel: string | null;
    previousYearStatus: string | null;
    offlineServices: string[];
    activeClassAssignments: number;
    departedNeedingTeacher?: number;
    scheduledDepartures?: number;
  };
  loginTrend?: Array<{ date: string; count: number }>;
  settings?: {
    schoolName: string;
    currentSchoolYear: string;
    currentTerm: string;
    gradeLock?: boolean;
    transitionLock?: boolean;
  };
  termLabels: TermLabels;
}

export interface AdminUser {
  id: string;
  username: string;
  role: "TEACHER" | "ADMIN" | "REGISTRAR";
  firstName?: string;
  lastName?: string;
  email?: string;
  status: string;
  lastActive: string;
  createdAt: string;
  teacher?: {
    id?: string;
    employeeId: string;
    specialization?: string;
  };
  enrollpro?: {
    teacherId: number | null;
    employeeId: string | null;
    firstName: string | null;
    middleName: string | null;
    lastName: string | null;
    email: string | null;
    contactNumber: string | null;
    designationTitle: string | null;
    department: string | null;
    plantillaPosition: string | null;
    specialization: string | null;
    sex: string | null;
    isActive: boolean | null;
    serviceStatus?: string | null;
    serviceEffectiveDate?: string | null;
    serviceUntilDate?: string | null;
    serviceRemarks?: string | null;
    serviceEvidencePaths?: string[] | null;
    serviceStatusChangedAt?: string | null;
  } | null;
  activeAssignments?: number;
}

export interface AuditLogResponse {
  logs: AdminAuditLog[];
  total: number;
  counts: {
    total: number;
    creates: number;
    updates: number;
    deletes: number;
    logins: number;
    critical: number;
    today?: number;
    failed?: number;
    uniqueDevices?: number;
    gradeChanges?: number;
    activeStaff?: number;
  };
}

export interface AuditLogQuery {
  action?: string;
  severity?: string;
  network?: string;
  deviceType?: string;
  outcome?: string;
  userId?: string;
  userRole?: string;
  targetType?: string;
  category?: string;
  from?: string;
  to?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface AuditActorSummary {
  userId: string;
  name: string;
  role: string;
  employeeId?: string | null;
  total: number;
  gradeChanges: number;
  critical: number;
  lastActiveAt: string;
}

export interface AuditLogFacets {
  actors: AuditActorSummary[];
  targetTypes: Array<{ targetType: string; count: number }>;
}

export interface SystemSettings {
  id: string;
  schoolName: string;
  schoolId: string;
  division: string;
  region: string;
  district: string;
  schoolHeadName?: string | null;
  address?: string | null;
  contactNumber?: string | null;
  email?: string | null;
  currentSchoolYear: string;
  currentTerm: string;
  // Academic calendar dates
  t1StartDate?: string;
  t1EndDate?: string;
  t2StartDate?: string;
  t2EndDate?: string;
  t3StartDate?: string;
  t3EndDate?: string;
  termDatesDerived?: boolean;
  autoAdvanceTerm?: boolean;
  // Theming
  logoUrl?: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  sessionTimeout: number;
  maxLoginAttempts: number;
  passwordMinLength: number;
  requireSpecialChar: boolean;
  lastEnrollProSync?: string;
  gradeLock?: boolean;
  transitionLock?: boolean;
  transitionNote?: string;
  auditLogRetentionDays?: number;
  syncHistoryRetentionDays?: number;
  gradeSnapshotRetentionDays?: number;
  /** Computed by the server: true only when DEMO_TERM_MODE is enabled. */
  demoTermMode?: boolean;
  /** Computed by the server: additive EnrollPro term context (FIX-03a). */
  termState?: TermState;
  currentDate?: string | null;
  timeSource?: 'SYSTEM' | 'MOCKED' | 'UNKNOWN';
  upcomingTerm?: TermWindow | null;
}

export interface GradingConfig {
  id: string;
  subjectType: string;
  writtenWorkWeight: number;
  performanceTaskWeight: number;
  quarterlyAssessWeight: number;
  isDepEdDefault: boolean;
  /** Additive display hint: active-year subjects using this type. */
  usageCount?: number;
  subjects?: Array<{ id: string; code: string; name: string }>;
}

export interface TermLabels {
  T1: string;
  T2: string;
  T3: string;
}

export interface ExternalServiceHealth {
  name: string;
  url: string;
  online: boolean;
  httpStatus: number | null;
  latencyMs: number;
  status: "HEALTHY" | "DEGRADED" | "DOWN";
  error?: string;
}

export interface SyncHistoryItem {
  id: string;
  source: string;
  status: string;
  durationMs: number;
  startedAt: string;
  completedAt: string;
  error?: string | null;
  createdAt: string;
}

export interface AdminSystemHealth {
  status: "HEALTHY" | "DEGRADED";
  timestamp: string;
  responseTimeMs: number;
  local: {
    uptimeSeconds: number;
    memory: {
      rss: number;
      heapTotal: number;
      heapUsed: number;
      external: number;
    };
    database: {
      online: boolean;
      latencyMs: number;
      error?: string;
    };
  };
  external: {
    enrollpro: ExternalServiceHealth;
    atlas: ExternalServiceHealth;
    aims: ExternalServiceHealth;
  };
  sync: {
    coordinator: {
      running: boolean;
      cycleCount: number;
      lastSyncAt: string | null;
      config: {
        intervalMinutes: number;
        brandingEveryNCycles: number;
        circuitBreakerFailureThreshold: number;
        circuitBreakerCooldownMs: number;
      };
    };
    circuitBreaker: {
      open: boolean;
      openedAt: string | null;
      reason: string | null;
      consecutiveCriticalFailures: number;
      failureThreshold: number;
      cooldownMs: number;
    };
    // ATLAS teaching-load pipeline (the hidden failure that empties teacher class lists)
    atlasTeachingLoad?: {
      state: "POPULATED" | "EMPTY" | "UNAVAILABLE" | "MISSING" | "INACTIVE" | "REJECTED" | "AUTH" | "MISMATCH" | "UNKNOWN";
      atlasSchoolYearId: number | null;
      atlasSchoolYearLabel: string | null;
      atlasYearSource: string | null;
      assignmentsInPayload: number;
      assignmentsApplied: number;
      consecutiveFailures: number;
      lastError: string | null;
      lastCheckedAt: string | null;
      lastSuccessAt: string | null;
    };
    recentHistory: SyncHistoryItem[];
  };
}

// RL-4a: role-agnostic public settings (term labels + active year/term only).
// Used by teacher/registrar pages; the admin-only /admin/settings endpoint is
// reserved for admins.
export interface PublicSettingsData {
  settings: {
    currentSchoolYear?: string;
    currentTerm?: string;
    termDatesDerived?: boolean;
    schoolName?: string;
    schoolId?: string;
    division?: string;
    region?: string;
    schoolHeadName?: string | null;
    address?: string;
    logoUrl?: string;
  };
  termLabels: TermLabels;
}

export const publicSettingsApi = {
  getSettings: () => api.get<PublicSettingsData>("/admin/settings/public"),
};

export type GradingMode = "TRANSMUTED" | "ZERO_BASED";

export interface GradingModeResponse {
  mode: GradingMode;
  recommendedMode: GradingMode;
  schoolYear: { id: string; label: string; status: string };
  canChange: boolean;
  blockedReason: string | null;
  gradeCount: number;
}

export interface GradingModeRecomputeSummary {
  scanned: number;
  updated: number;
  unrecomputable: number;
  durationMs: number;
  byMode: Record<GradingMode, number>;
}

export type SubjectClassificationSource = "ATLAS" | "INFERRED" | "ADMIN";

export interface SubjectClassificationItem {
  id: string;
  code: string;
  name: string;
  type: string;
  gradingProfileKey: string | null;
  declaredGradingProfileKey: string | null;
  classificationSource: SubjectClassificationSource;
  needsReview: boolean;
  needsReviewReason: string | null;
  programCodes: string[];
  isCoreCurriculum: boolean | null;
  learningArea: { code: string | null; label: string | null };
  componentOf: string | null;
  effectiveFrom: string | null;
  retiredAt: string | null;
  retiredReason: string | null;
  classificationUpdatedAt: string | null;
  classificationSyncedAt: string | null;
  activeSchoolYearGradeCount: number;
  classAssignmentCount: number;
}

export interface SubjectClassificationListResponse {
  subjects: SubjectClassificationItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface SubjectClassificationDetailResponse {
  subject: SubjectClassificationItem;
}

export interface SubjectClassificationMutationResponse {
  message: string;
  subject: SubjectClassificationItem;
  recompute: GradingModeRecomputeSummary | null;
}

export interface SubjectClassificationBulkApproveResponse {
  results: Array<{
    id: string;
    status: "APPROVED" | "SKIPPED" | "FAILED";
    reason?: string;
    message?: string;
    gradingProfileKey?: string | null;
  }>;
  counts: { approved: number; skipped: number; failed: number };
  recompute: GradingModeRecomputeSummary | null;
}

export interface SubjectClassificationProfileOption {
  key: string;
  writtenWorkWeight: number;
  performanceTaskWeight: number;
  quarterlyAssessWeight: number;
  templateGroup: string;
  source: string;
}

export interface SubjectClassificationHealth {
  total: number;
  byReason: Record<string, number>;
  bySource: Record<string, number>;
  retired: number;
  missingProfile: number;
  lastSubjectCatalogVersion: string | null;
}

export interface GradingProfileAdminRow {
  id: string;
  key: string;
  schoolYear: string;
  writtenWorkWeight: number;
  performanceTaskWeight: number;
  quarterlyAssessWeight: number;
  templateGroup: string;
  isDepEdDefault: boolean;
  source: string;
  notes: string | null;
  usageCount: number;
  updatedAt: string;
}

export interface GradingProfileListResponse {
  schoolYear: { label: string; status: string; archived: boolean };
  profiles: GradingProfileAdminRow[];
}

export interface GradingProfileMutationResponse {
  message?: string;
  profile: GradingProfileAdminRow;
  recompute: GradingModeRecomputeSummary | null;
}

export interface GradingProfileResetResponse {
  message: string;
  schoolYear: string;
  profiles: GradingProfileAdminRow[];
  recompute: GradingModeRecomputeSummary | null;
}

export interface TeacherArchiveRow {
  id: string;
  schoolYearId: string;
  schoolYear: string;
  teacherId: string;
  teacherUserId: string | null;
  employeeId: string | null;
  teacherName: string;
  status: "PENDING" | "COMPLETE" | "FAILED";
  error: string | null;
  schemaVersion: number;
  encoding: string;
  rawBytes: number | null;
  compressedBytes: number | null;
  checksum: string | null;
  stats: Record<string, number> | null;
  dataQuality: { warnings?: string[]; [key: string]: unknown } | null;
  source: string;
  createdBy: string | null;
  createdAt: string;
  completedAt: string | null;
  updatedAt: string;
}

export interface TeacherArchiveListResponse {
  schoolYear: {
    id: string;
    label: string;
    status: string;
    startDate: string | null;
    endDate: string | null;
    archivedAt: string | null;
  } | null;
  counts: {
    expectedTeachers: number;
    complete: number;
    pending: number;
    failed: number;
    total: number;
    totalRawBytes: number;
    totalCompressedBytes: number;
  };
  pagination: { page: number; pageSize: number; total: number };
  teachers: TeacherArchiveRow[];
}

export interface TeachingLoadHistoryRow {
  id: string;
  atlasChangeId: number;
  schoolYearLabel: string;
  subjectCode: string;
  subjectId: string | null;
  resolvedSubjectCode: string | null;
  subjectName: string | null;
  sectionExternalId: number | null;
  sectionId: string | null;
  sectionName: string | null;
  sectionGradeLevel: string | null;
  previousFacultyId: string | null;
  facultyId: string | null;
  previousAtlasId: number | null;
  facultyAtlasId: number | null;
  previousTeacherName: string | null;
  teacherName: string | null;
  reason: string;
  category: string;
  changedAt: string;
  changedBy: string | null;
  changedByName: string | null;
  batchKey: string | null;
  resolved: boolean;
  discrepancy: string | null;
  createdAt: string;
}

export interface TeachingLoadHistoryParams {
  schoolYear?: string;
  sectionId?: string;
  subjectCode?: string;
  teacherId?: string;
  reason?: string;
  category?: string;
  page?: number;
  limit?: number;
}

export interface TeachingLoadHistoryResponse {
  rows: TeachingLoadHistoryRow[];
  total: number;
  page: number;
  limit: number;
}

export const adminApi = {
  // Dashboard
  getDashboard: () => api.get<AdminDashboard>("/admin/dashboard"),

  // Dev / Demo tools
  seedScores: (body: {
    action: "seed" | "clear";
    finalized?: boolean;
    clearFirst?: boolean;
    /**
     * "all-pass" seeds no retained/remedial/program-failure learners.
     * "enrollpro-cases" seeds 1 STE probation, 1 retained, and 1 conditionally
     * promoted learner per grade level (G7-G9).
     */
    profile?: "default" | "all-pass" | "enrollpro-cases";
  }) =>
    api.post<{
      message: string;
      output?: string;
      summary?: string;
      cleared?: { grades: number; snapshots: number; remedial: number; promotionStatus: number };
    }>("/admin/dev/seed-scores", body),

  seedAttendance: (body: { action: "seed" | "clear"; clearFirst?: boolean }) =>
    api.post<{
      message: string;
      output?: string;
      summary?: string;
      cleared?: { attendance: number };
    }>("/admin/dev/seed-attendance", body),

  // User Management
  getUsers: (params?: { search?: string; role?: string; status?: string }) =>
    api.get<{ users: AdminUser[] }>("/admin/users", { params }),

  createUser: (data: {
    username: string;
    password: string;
    role: string;
    firstName?: string;
    lastName?: string;
    email?: string;
    employeeId?: string;
    specialization?: string;
  }) => api.post<{ message: string; user: AdminUser }>("/admin/users", data),

  updateUser: (
    id: string,
    data: {
      username?: string;
      password?: string;
      role?: string;
      firstName?: string;
      lastName?: string;
      email?: string;
      employeeId?: string;
      specialization?: string;
    }
  ) => api.put<{ message: string; user: AdminUser }>(`/admin/users/${id}`, data),

  deleteUser: (id: string) => api.delete<{ message: string }>(`/admin/users/${id}`),

  // Audit Logs
  getLogs: (params?: AuditLogQuery) =>
    api.get<AuditLogResponse>("/admin/logs", { params }),

  getLogFacets: () => api.get<AuditLogFacets>("/admin/logs/facets"),

  exportLogs: (params?: AuditLogQuery) =>
    api.get("/admin/logs/export", { params, responseType: "blob" }),

  // System Settings
  getSettings: () => api.get<{ settings: SystemSettings; termLabels: TermLabels }>("/admin/settings"),

  updateSettings: (data: Partial<SystemSettings>) =>
    api.put<{ message: string; settings: SystemSettings }>("/admin/settings", data),

  toggleGradeLock: (locked: boolean) =>
    api.post<{ message: string; gradeLock: boolean }>("/admin/settings/grade-lock", { locked }),

  toggleTransitionLock: (locked: boolean, note?: string) =>
    api.post<{ message: string; transitionLock: boolean }>("/admin/settings/transition-lock", { locked, note }),

  getYearLocks: () =>
    api.get<{
      locks: Array<{
        schoolYearId: string;
        label: string;
        status: string;
        yearLock: { isLocked: boolean; lockedBy: string | null; lockedAt: string | null; unlockedBy: string | null; unlockedAt: string | null };
        termLocks: Array<{ term: "T1" | "T2" | "T3"; isLocked: boolean; lockedBy: string | null; lockedAt: string | null; unlockedBy: string | null; unlockedAt: string | null }>;
      }>;
    }>("/admin/year-locks"),

  toggleYearLock: (schoolYearId: string, locked: boolean) =>
    api.post<{ message: string; schoolYearId: string; locked: boolean }>(`/admin/year-locks/${schoolYearId}`, { locked }),

  toggleTermLock: (schoolYearId: string, term: "T1" | "T2" | "T3", locked: boolean) =>
    api.post<{ message: string; schoolYearId: string; term: string; locked: boolean }>(`/admin/term-locks/${schoolYearId}/${term}`, { locked }),

  getRolloverStatus: () =>
    api.get<{
      currentSY: { id: string; label: string; status: string } | null;
      previousYear: { id: string; label: string; status: string } | null;
      unfinalizedCount: number;
      unfinalizedSections: Array<{ sectionId: string; sectionName: string; gradeLevel: string; draftBlockerCount: number }>;
      remedialBlockCount: number;
      remedialBlockStudents: Array<{ lrn: string; name: string; grade: string; section: string; pendingSubjects: string[] }>;
      canArchive: boolean;
    }>("/admin/rollover-status"),

  archiveYear: (schoolYearId: string) =>
    api.post<{ message: string; schoolYearId: string }>("/admin/archive-year", { schoolYearId }),

  uploadLogo: (file: File) => {
    const formData = new FormData();
    formData.append("logo", file);
    return api.post<{ message: string; logoUrl: string }>("/admin/settings/logo", formData, {
      headers: { "Content-Type": "multipart/form-data" },
    });
  },

  updateColors: (colors: { primaryColor: string; secondaryColor: string; accentColor: string }) =>
    api.put<{ message: string; colors: { primaryColor: string; secondaryColor: string; accentColor: string } }>(
      "/admin/settings/colors",
      colors
    ),

  syncFromEnrollPro: () =>
    api.post<{ message: string; settings: SystemSettings }>("/admin/settings/sync-enrollpro", {}),

  // System Health & Diagnostics
  getSystemHealth: () => api.get<AdminSystemHealth>("/admin/system/health"),

  getSyncHistory: (limit = 25) =>
    api.get<{ history: SyncHistoryItem[]; count: number }>("/admin/system/sync-history", { params: { limit } }),

  runSystemSync: () =>
    api.post<{
      message: string;
      skipped?: boolean;
      waitedMs?: number;
      waitedForRunningCycle?: boolean;
      result: {
        timestamp?: string;
        durationMs?: number;
        error?: string;
        skipped?: boolean;
        partial?: boolean;
        partialReason?: string | null;
        enrollpro?: {
          advisoriesSynced?: number;
          studentsFetched?: number;
          studentsSynced?: number;
          studentsSkipped?: number;
          studentsDropped?: number;
          teachersMatched?: number;
          errors?: string[];
          rolloverBlocked?: boolean;
        } | null;
        atlas?: {
          matched?: number;
          created?: number;
          deleted?: number;
          teachersWithLoads?: number;
          errors?: string[];
        } | null;
        transferees?: { tagged?: number } | null;
        aims?: { status?: string; coursesSynced?: number; scoresUpserted?: number } | null;
        branding?: boolean;
      };
    }>("/admin/system/sync/run", {}),

  // Grading Config
  getGradingConfig: () => api.get<{ configs: GradingConfig[]; termLabels: TermLabels }>("/admin/grading-config"),

  updateGradingConfig: (
    subjectType: string,
    data: { writtenWorkWeight: number; performanceTaskWeight: number; quarterlyAssessWeight: number }
  ) => api.put<{ message: string; config: GradingConfig }>(`/admin/grading-config/${subjectType}`, data),

  resetGradingConfig: () => api.post<{ message: string; configs: GradingConfig[]; termLabels: TermLabels }>("/admin/grading-config/reset"),

  // Subject Classification Review
  getSubjectClassifications: (params?: {
    search?: string;
    program?: string;
    profile?: string;
    needsReview?: boolean;
    reason?: string;
    retired?: boolean;
    page?: number;
    pageSize?: number;
  }) => api.get<SubjectClassificationListResponse>("/admin/subject-classification", { params }),

  getSubjectClassification: (id: string) =>
    api.get<SubjectClassificationDetailResponse>(`/admin/subject-classification/${id}`),

  getSubjectClassificationProfiles: () =>
    api.get<{ profiles: SubjectClassificationProfileOption[] }>(
      "/admin/subject-classification/profiles",
    ),

  getSubjectClassificationPrograms: () =>
    api.get<{ programs: string[] }>("/admin/subject-classification/programs"),

  getSubjectClassificationHealth: () =>
    api.get<SubjectClassificationHealth>("/admin/subject-classification/health"),

  approveSubjectClassification: (id: string) =>
    api.post<SubjectClassificationMutationResponse>(
      `/admin/subject-classification/${id}/approve`,
    ),

  rejectSubjectClassification: (id: string) =>
    api.post<SubjectClassificationMutationResponse>(
      `/admin/subject-classification/${id}/reject`,
    ),

  clearSubjectClassificationOverride: (id: string) =>
    api.post<SubjectClassificationMutationResponse>(
      `/admin/subject-classification/${id}/clear-override`,
    ),

  overrideSubjectClassification: (id: string, gradingProfileKey: string) =>
    api.put<SubjectClassificationMutationResponse>(
      `/admin/subject-classification/${id}/override`,
      { gradingProfileKey },
    ),

  bulkApproveSubjectClassifications: (ids: string[]) =>
    api.post<SubjectClassificationBulkApproveResponse>(
      "/admin/subject-classification/bulk-approve",
      { ids },
    ),

  // Grading Profiles (D3)
  getGradingProfiles: (schoolYear?: string) =>
    api.get<GradingProfileListResponse>("/admin/grading-profiles", {
      params: schoolYear ? { schoolYear } : {},
    }),

  createGradingProfile: (data: {
    key: string;
    schoolYear: string;
    writtenWorkWeight: number;
    performanceTaskWeight: number;
    quarterlyAssessWeight: number;
    templateGroup: "CORE" | "PERFORMANCE";
  }) => api.post<{ profile: GradingProfileAdminRow }>("/admin/grading-profiles", data),

  updateGradingProfile: (
    id: string,
    data: {
      writtenWorkWeight: number;
      performanceTaskWeight: number;
      quarterlyAssessWeight: number;
      templateGroup: "CORE" | "PERFORMANCE";
    },
  ) => api.put<GradingProfileMutationResponse>(`/admin/grading-profiles/${id}`, data),

  resetGradingProfiles: () =>
    api.post<GradingProfileResetResponse>("/admin/grading-profiles/reset"),

  // Class Assignments (Teaching Load)
  getClassAssignmentOptions: (schoolYear?: string) =>
    api.get<{ teachers: any[]; subjects: any[]; sections: any[] }>("/admin/class-assignments/options", {
      params: schoolYear ? { schoolYear } : {},
    }),

  getTeachingLoadHistory: (params?: TeachingLoadHistoryParams) =>
    api.get<TeachingLoadHistoryResponse>("/admin/teaching-load/history", { params }),

  getClassAssignments: (schoolYear?: string) =>
    api.get<{
      assignments: any[];
      workloadSummary?: Array<{
        teacherId: string;
        teacherName: string;
        sectionId: string;
        sectionName: string;
        gradeLevel: string;
        hgMinutes: number;
        advisoryRoleMinutes: number;
        otherSubjectMinutes: number;
        totalMinutes: number;
      }>;
    }>("/admin/class-assignments", {
      params: schoolYear ? { schoolYear } : {},
    }),

  createClassAssignment: (data: { teacherId: string; subjectId: string; sectionId: string; schoolYear: string }) =>
    api.post<{ message: string; assignment: any }>("/admin/class-assignments", data),

  deleteClassAssignment: (id: string) =>
    api.delete<{ message: string }>(`/admin/class-assignments/${id}`),

  restoreClassAssignment: (id: string) =>
    api.post<any>(`/admin/class-assignments/${id}/restore`),

  // ─── Grading Mode ─────────────────────────────────────────────────────────
  getGradingMode: () => api.get<GradingModeResponse>("/admin/grading-mode"),

  updateGradingMode: (mode: GradingMode) =>
    api.put<{
      mode: GradingMode;
      schoolYear: { id: string; label: string };
      recompute: GradingModeRecomputeSummary;
    }>("/admin/grading-mode", { mode }),

  recomputeGradingMode: () =>
    api.post<{
      schoolYear: { id: string; label: string };
      recompute: GradingModeRecomputeSummary;
    }>("/admin/grading-mode/recompute"),

  // ─── Transmutation Table ─────────────────────────────────────────────────
  getTransmutationTable: () =>
    api.get<Array<{ id: string; minGrade: number; maxGrade: number; transmutedGrade: number; isDefault: boolean }>>("/admin/transmutation-table"),

  updateTransmutationTable: (entries: Array<{ minGrade: number; maxGrade: number; transmutedGrade: number }>) =>
    api.put<Array<{ id: string; minGrade: number; maxGrade: number; transmutedGrade: number; isDefault: boolean }>>("/admin/transmutation-table", { entries }),

  addTransmutationRow: (entry: { minGrade: number; maxGrade: number; transmutedGrade: number }) =>
    api.post<{ id: string; minGrade: number; maxGrade: number; transmutedGrade: number; isDefault: boolean }>("/admin/transmutation-table/rows", entry),

  updateTransmutationRow: (id: string, entry: { minGrade: number; maxGrade: number; transmutedGrade: number }) =>
    api.put<{ id: string; minGrade: number; maxGrade: number; transmutedGrade: number }>(`/admin/transmutation-table/${id}`, entry),

  deleteTransmutationRow: (id: string) =>
    api.delete<{ message: string }>(`/admin/transmutation-table/${id}`),

  resetTransmutationTable: () =>
    api.post<Array<{ id: string; minGrade: number; maxGrade: number; transmutedGrade: number; isDefault: boolean }>>("/admin/transmutation-table/reset"),

  // ─── Per-Subject Weight Overrides ────────────────────────────────────────
  getSubjectWeights: () =>
    api.get<Array<{ id: string; code: string; name: string; type: string; gradeLevels: string[]; writtenWorkWeight: number | null; perfTaskWeight: number | null; quarterlyAssessWeight: number | null; hasOverride: boolean }>>("/admin/subject-weights"),

  updateSubjectWeight: (subjectId: string, weights: { writtenWorkWeight: number; perfTaskWeight: number; quarterlyAssessWeight: number }) =>
    api.put<{ id: string }>(`/admin/subject-weights/${subjectId}`, weights),

  clearSubjectWeightOverride: (subjectId: string) =>
    api.delete<{ id: string }>(`/admin/subject-weights/${subjectId}`),

  bulkUpdateSubjectWeights: (updates: Array<{ subjectId: string; writtenWorkWeight?: number | null; perfTaskWeight?: number | null; quarterlyAssessWeight?: number | null }>) =>
    api.post<{ message: string }>("/admin/subject-weights/bulk", { updates }),

  // ─── School Years ────────────────────────────────────────────────────────
  getSchoolYears: () =>
    api.get<{ schoolYears: Array<{ id: string; label: string; status: string; startDate: string | null; endDate: string | null; archivedAt: string | null; createdAt: string }> }>("/admin/school-years"),

  createSchoolYear: (data: { label: string; startDate?: string; endDate?: string }) =>
    api.post<{ id: string; label: string; status: string }>("/admin/school-years", data),

  updateSchoolYear: (id: string, data: { status?: string; startDate?: string; endDate?: string }) =>
    api.patch<{ id: string; status: string; archivedAt: string | null }>(`/admin/school-years/${id}`, data),

  deleteSchoolYear: (id: string) =>
    api.delete<{ message: string }>(`/admin/school-years/${id}`),

  // ─── Teacher Year Archives ────────────────────────────────────────────────
  getTeacherArchives: (params: {
    schoolYearId?: string;
    status?: "PENDING" | "COMPLETE" | "FAILED";
    search?: string;
    page?: number;
    pageSize?: number;
  }) => api.get<TeacherArchiveListResponse>("/admin/teacher-archives", { params }),

  getTeacherArchive: (id: string) =>
    api.get<{ teacher: TeacherArchiveRow }>(`/admin/teacher-archives/${id}`),

  downloadTeacherArchive: (id: string, format: "xlsx" | "json" | "json.gz" = "xlsx") =>
    api.get<Blob>(`/admin/teacher-archives/${id}/download`, {
      params: { format },
      responseType: "blob",
    }),

  backfillTeacherArchives: (data: { schoolYearId: string; regenerate?: boolean }) =>
    api.post<{
      queued: number;
      schoolYear: string;
      considered: number;
      completed: number;
      failed: number;
      skipped: number;
      rawBytes: number;
      compressedBytes: number;
      durationMs: number;
    }>("/admin/teacher-archives/backfill", data),

  // ─── Term Display Labels ──────────────────────────────────────────────────
  getTermLabels: () =>
    api.get<{ termLabels: TermLabels }>("/admin/term-labels"),

  updateTermLabels: (data: { termLabelT1?: string; termLabelT2?: string; termLabelT3?: string }) =>
    api.put<{ message: string; termLabels: TermLabels }>("/admin/term-labels", data),
};

export const teacherArchivesApi = {
  list: () =>
    api.get<{
      archives: TeacherArchiveRow[];
      totals: { count: number; rawBytes: number; compressedBytes: number };
    }>("/teacher-archives"),

  classes: (id: string) =>
    api.get<{
      archive: { id: string; schoolYear: string; teacherName: string };
      classes: Array<{
        classAssignmentId: string;
        subjectCode: string;
        subjectName: string;
        sectionId: string;
        sectionName: string;
        teachingMinutes: number | null;
        terms: string[];
      }>;
    }>(`/teacher-archives/${id}/classes`),

  download: (id: string, format: "xlsx" | "json" | "json.gz" = "xlsx") =>
    api.get<Blob>(`/teacher-archives/${id}/download`, {
      params: { format },
      responseType: "blob",
    }),
};

export default api;
