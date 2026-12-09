/**
 * SMART Buddy FAQ knowledge base.
 *
 * Deliberately client-side and static: the FAQ is the no-AI path and must keep
 * working with no API key, no network, and inside the PWA offline cache.
 *
 * Keep answers short, action-oriented, and aligned with what SMART actually
 * does. If a workflow changes, update the matching entry here — the AI system
 * prompt on the server carries a condensed copy of the same facts.
 */

import type { SpotlightArea } from "@/lib/spotlight";

export type FaqCategoryId =
  | "grading"
  | "attendance"
  | "advisory"
  | "records"
  | "sync"
  | "account";

export interface FaqCategory {
  id: FaqCategoryId;
  label: string;
}

export interface FaqExample {
  /** Path inside /public, e.g. "tutorial/02-class-records.jpg". */
  image: string;
  alt: string;
  highlight: SpotlightArea;
  caption: string;
}

export interface FaqEntry {
  id: string;
  category: FaqCategoryId;
  question: string;
  answer: string[];
  keywords: string[];
  /** Optional in-app shortcut shown with the answer. */
  link?: { label: string; href: string };
  /** Visual example shown inside the expanded answer. */
  example?: FaqExample;
}

export const FAQ_CATEGORIES: FaqCategory[] = [
  { id: "grading", label: "Grading" },
  { id: "attendance", label: "Attendance" },
  { id: "advisory", label: "Advisory" },
  { id: "records", label: "Records & Forms" },
  { id: "sync", label: "Sync & Offline" },
  { id: "account", label: "Account & Access" },
];

const RAW_FAQ_ENTRIES: FaqEntry[] = [
  // ── Grading ───────────────────────────────────────────────────────────────
  {
    id: "grades-submit",
    category: "grading",
    question: "How do I submit grades?",
    answer: [
      "Open Class Records and choose the class. Use the term selector to pick the term you are grading.",
      "Enter the Written Work, Performance Task, and Term Assessment scores for each learner. SMART computes the initial grade and quarterly grade when the row is saved.",
      "Save each row or use the batch save. Once the registrar finalizes the section and term, the record becomes read-only.",
    ],
    keywords: ["submit", "submission", "encode", "save", "grades", "class record", "ww", "pt", "ta"],
    link: { label: "Open Class Records", href: "/teacher/classes" },
  },
  {
    id: "grades-how-computed",
    category: "grading",
    question: "How are quarterly grades computed?",
    answer: [
      "SMART computes Written Work (WW), Performance Task (PT), and Term Assessment (TA) percentages from the scores you enter, then applies the subject's weights.",
      "The initial grade is the weighted percentage. The quarterly grade is the transmuted value from the DepEd transmutation table. The class record header shows the effective weights for that subject.",
      "Do not compute the final grade by hand — save the scores and let SMART recalculate.",
    ],
    keywords: ["grade", "computation", "ww", "pt", "ta", "weights", "transmutation", "initial", "quarterly", "submit"],
    link: { label: "Open Class Records", href: "/teacher/classes" },
  },
  {
    id: "grades-locked",
    category: "grading",
    question: "Why is my class record locked?",
    answer: [
      "Locks are applied in this order: archived class, year lock, term lock, then the system-wide grade lock.",
      "A term lock starts when the term ends. An approved Grade Edit Request can bypass a term lock only — it never bypasses a year lock or an archived class.",
      "If the registrar finalized the grades, ask the registrar to reopen the correction window before editing.",
    ],
    keywords: ["locked", "lock", "deadline", "term", "year", "archived", "finalized", "cannot edit", "read only"],
  },
  {
    id: "grades-edit-request",
    category: "grading",
    question: "How do I request a grade edit after the deadline?",
    answer: [
      "Open the class record and choose the edit-request action, or go to the edit request page. Select the term and give a clear reason.",
      "An admin approves the request and opens a time-limited correction window. Make the correction before the window closes.",
      "The approval bypasses the term lock only. Year-locked or archived classes still require admin or registrar action.",
    ],
    keywords: ["edit request", "correction", "deadline", "after deadline", "unlock", "approve", "window"],
  },
  {
    id: "grades-initial-vs-quarterly",
    category: "grading",
    question: "What is the difference between initial grade and quarterly grade?",
    answer: [
      "The initial grade is the weighted raw percentage from WW, PT, and TA. The quarterly grade is the value after transmutation.",
      "The qualitative descriptor (Outstanding, Very Satisfactory, Satisfactory, Fairly Satisfactory, Did Not Meet Expectations) is based on the quarterly grade.",
    ],
    keywords: ["initial grade", "quarterly grade", "transmuted", "descriptor", "rating"],
  },
  {
    id: "grades-rotation",
    category: "grading",
    question: "Why do some subjects only appear in one term?",
    answer: [
      "Rotation subjects are scheduled for a specific term. Each rotation subject keeps its own term: rank 1 is T1, rank 2 is T2, rank 3 is T3.",
      "Use the term selector in the class record to switch terms. A subject that is not scheduled for the selected term will not appear.",
      "The current term comes from EnrollPro. Do not change the system term manually.",
    ],
    keywords: ["rotation", "rotating", "subject missing", "term", "t1", "t2", "t3", "schedule"],
  },
  {
    id: "grades-blank",
    category: "grading",
    question: "Why is a learner's grade blank even though I entered scores?",
    answer: [
      "Check that every score has a maximum value and that the term was saved. A missing maximum makes the percentage incomplete.",
      "Also check whether the learner's enrollment is dropped or transferred, or whether the grade is finalized and therefore skipped.",
      "Save the row, then refresh the class record to confirm the computed grade.",
    ],
    keywords: ["blank", "missing grade", "no grade", "scores", "max score", "not computing", "zero"],
  },
  {
    id: "grades-excel",
    category: "grading",
    question: "How do I use the Excel class record?",
    answer: [
      "In a class record, use Download pre-filled Excel to get the official E-Class-Record with your roster already filled in.",
      "Encode the scores in Excel, then use Import filled Excel. SMART shows a preview before saving and skips unmatched, locked, or finalized records.",
      "Save any unsaved scores in SMART before importing. If the class is read-only, importing is disabled.",
    ],
    keywords: ["excel", "xlsx", "e-class-record", "ecr", "download", "upload", "import", "export"],
  },
  {
    id: "grades-aims",
    category: "grading",
    question: "How does the AIMS integration work?",
    answer: [
      "Open the class record and choose Connect AIMS. Pick the matching AIMS course, then import assessment scores.",
      "SMART imports the raw scores and always recomputes and transmutes locally. It never trusts a grade computed by AIMS.",
      "If scores change in AIMS later, use the AIMS review action to see the differences before applying them.",
    ],
    keywords: ["aims", "lms", "connect", "import scores", "sync scores", "assessment"],
  },
  {
    id: "grades-clear",
    category: "grading",
    question: "Can I clear or delete grades?",
    answer: [
      "A class-wide clear-scores action is available in the class record. It removes the score entries for the selected term so you can start over.",
      "Clearing is blocked when the class is locked, archived, or finalized, and it is recorded in the audit log.",
      "Delete individual score columns carefully — clear only what you intend to replace.",
    ],
    keywords: ["clear", "delete", "remove", "reset", "scores", "start over"],
  },
  {
    id: "grades-inherited",
    category: "grading",
    question: "Why do I see inherited grades from another teacher?",
    answer: [
      "When a class is reassigned, SMART carries the previous teacher's grades forward so learners do not lose their record.",
      "Inherited entries are shown for context and are read-only. Continue encoding the terms that belong to you.",
      "If the inherited data looks wrong, contact the admin or registrar — do not overwrite it with duplicate scores.",
    ],
    keywords: ["inherited", "previous teacher", "substitute", "reassigned", "carry over", "read only"],
  },

  // ── Attendance ────────────────────────────────────────────────────────────
  {
    id: "attendance-take",
    category: "attendance",
    question: "How do I take daily attendance?",
    answer: [
      "Open Attendance from the teacher menu. Attendance is for your advisory class and follows the SF2 daily attendance format.",
      "Choose the date, mark each learner Present, Absent, Late, or Excused, add remarks if needed, then save.",
      "Save & next day moves you to the next school day. You can return to an earlier date to correct a mark.",
    ],
    keywords: ["attendance", "daily", "present", "absent", "late", "excused", "sf2", "save", "next day"],
    link: { label: "Open Attendance", href: "/teacher/attendance" },
  },
  {
    id: "attendance-missing",
    category: "attendance",
    question: "Why is Attendance missing from my menu?",
    answer: [
      "Attendance is advisory-based. Only teachers assigned as an adviser see the Attendance and Attendance Reports entries.",
      "The adviser assignment comes from EnrollPro. If you should be an adviser, ask the registrar to confirm the assignment, then sync.",
    ],
    keywords: ["attendance missing", "no advisory", "adviser", "menu", "cannot see", "hidden"],
  },
  {
    id: "attendance-fix",
    category: "attendance",
    question: "How do I correct attendance for a past date?",
    answer: [
      "Go back to the date in Attendance, change the marks, and save again. The latest saved values replace the previous ones.",
      "If the date is closed or the page is read-only, ask the registrar or admin to reopen the record.",
    ],
    keywords: ["attendance", "past date", "correct", "edit", "wrong", "change", "fix"],
  },
  {
    id: "attendance-reports",
    category: "attendance",
    question: "How do I generate attendance reports?",
    answer: [
      "Open Attendance Reports, choose the month and section, then review the summary before printing or exporting.",
      "The report follows the SF2 layout, including daily present counts, absences, tardiness, and the monthly percentage.",
    ],
    keywords: ["attendance report", "sf2", "monthly", "print", "export", "summary", "percentage"],
    link: { label: "Open Attendance Reports", href: "/teacher/attendance-reports" },
  },

  // ── Advisory ──────────────────────────────────────────────────────────────
  {
    id: "advisory-view",
    category: "advisory",
    question: "How do I view my advisory class?",
    answer: [
      "Open My Advisory to see your section, learner list, subject teachers, and quick insights.",
      "Use Sync from EnrollPro if the roster looks stale. The sync pulls the current section and learner assignments.",
    ],
    keywords: ["advisory", "section", "learners", "roster", "my class", "sync"],
    link: { label: "Open My Advisory", href: "/teacher/advisory" },
  },
  {
    id: "advisory-sf9",
    category: "advisory",
    question: "How do I print SF9 or a term card?",
    answer: [
      "Open My Advisory and choose Printables. You can generate SF9 progress reports and term cards for the advisory section.",
      "Choose the term when generating a term card. Use the print preview to confirm the learner details before printing.",
    ],
    keywords: ["sf9", "report card", "progress report", "term card", "print", "printables", "advisory"],
  },
  {
    id: "advisory-observed-values",
    category: "advisory",
    question: "How do I record observed values?",
    answer: [
      "In My Advisory, open the observed values panel, select the term, and rate each behavior as AO, SO, RO, or NO.",
      "Save the ratings for each learner. The values appear on the SF9 once saved.",
    ],
    keywords: ["observed values", "core values", "ao", "so", "ro", "no", "behavior", "sf9"],
  },
  {
    id: "advisory-empty",
    category: "advisory",
    question: "Why is my advisory page empty?",
    answer: [
      "SMART only shows an advisory when EnrollPro assigns you as the section adviser for the current school year.",
      "Try Sync from EnrollPro on the page. If the section still does not appear, ask the registrar to verify the adviser assignment in EnrollPro.",
    ],
    keywords: ["advisory empty", "no advisory", "not assigned", "section missing", "adviser"],
  },

  // ── Records & Forms ───────────────────────────────────────────────────────
  {
    id: "records-forms",
    category: "records",
    question: "Which school forms can SMART generate?",
    answer: [
      "SMART generates the common JHS forms: SF1 School Register, SF2 Daily Attendance, SF5 Promotion and Proficiency, SF6 Summary Promotion, SF9 Progress Report, and SF10 Permanent Record.",
      "Teachers generate class-level and advisory forms. The registrar handles school-wide forms and the permanent record.",
    ],
    keywords: ["school forms", "sf1", "sf2", "sf5", "sf6", "sf9", "sf10", "forms", "generate", "print"],
  },
  {
    id: "records-sf10",
    category: "records",
    question: "Where can I find a learner's SF10?",
    answer: [
      "SF10 is maintained by the registrar. Open Student Records, find the learner, and open the SF10 tab.",
      "Prior-school records and remedial entries are shown with the permanent record. If something is missing, coordinate with the registrar.",
    ],
    keywords: ["sf10", "permanent record", "student records", "prior school", "transferee"],
  },
  {
    id: "records-prior-year",
    category: "records",
    question: "Why are prior-year records missing?",
    answer: [
      "Most record views are scoped to one school year. Switch the school-year selector to the year you need.",
      "Historical forms and SF10 read prior years by school year, not by the active-class filter, so archived classes should still be visible.",
      "If the year is still missing, the data may not have synced from EnrollPro yet.",
    ],
    keywords: ["prior year", "last year", "school year", "missing records", "archive", "historical"],
  },
  {
    id: "records-print",
    category: "records",
    question: "How do I print a form or save it as PDF?",
    answer: [
      "Open the form, use Print or Print Preview, then choose your printer. To save a PDF, choose Save as PDF in the browser print dialog.",
      "Check the preview first — names, LRNs, and grades should match the learner's record before you print.",
    ],
    keywords: ["print", "pdf", "save as pdf", "preview", "printer", "form"],
  },

  // ── Sync & Offline ────────────────────────────────────────────────────────
  {
    id: "sync-offline",
    category: "sync",
    question: "What happens when EnrollPro is offline?",
    answer: [
      "SMART falls back to its local database and shows an offline banner. You can keep working on grades and attendance.",
      "When the connection returns, SMART syncs again. Student, section, and enrollment data should update automatically.",
      "Do not re-encode data just because a sync is delayed. Check the last-sync time first.",
    ],
    keywords: ["offline", "enrollpro", "down", "sync", "connection", "banner", "fallback", "stale"],
  },
  {
    id: "sync-stale-classes",
    category: "sync",
    question: "Why is my class list out of date?",
    answer: [
      "Class lists come from EnrollPro and refresh on a schedule. Pull to refresh or reload the page first.",
      "On My Advisory, use Sync from EnrollPro. If the class is still wrong, the assignment may have changed at the source.",
      "Admins can check System Health for the latest sync status.",
    ],
    keywords: ["class list", "stale", "out of date", "refresh", "missing class", "sync"],
  },
  {
    id: "sync-readonly",
    category: "sync",
    question: "Does SMART change data in EnrollPro or ATLAS?",
    answer: [
      "SMART treats EnrollPro and ATLAS as read-only sources for identity, enrollment, and scheduling data.",
      "Corrections to learner or section data must be made in the source system, then synced back to SMART.",
    ],
    keywords: ["writes", "change", "enrollpro", "atlas", "source of truth", "read only", "update"],
  },

  // ── Account & Access ──────────────────────────────────────────────────────
  {
    id: "account-portals",
    category: "account",
    question: "Which login page should I use?",
    answer: [
      "Teachers sign in at the teacher login, admins at the admin login, and registrars at the registrar login.",
      "Each portal has its own session, so signing in to one does not sign you in to the others.",
    ],
    keywords: ["login", "sign in", "portal", "admin", "registrar", "teacher", "password"],
  },
  {
    id: "account-session",
    category: "account",
    question: "I was logged out unexpectedly. What should I do?",
    answer: [
      "Your session token may have expired. Sign in again — SMART refreshes tokens automatically while the session is active.",
      "If it keeps happening, confirm your account is still ACTIVE with the admin. A deactivated account is blocked immediately.",
    ],
    keywords: ["logged out", "session", "expired", "token", "sign in again", "inactive"],
  },
  {
    id: "account-password",
    category: "account",
    question: "How do I change my password or account details?",
    answer: [
      "Account identity is owned by the school's source system. Ask the admin or registrar which system holds your account, then update it there.",
      "Never share your password with anyone, including the SMART Assistant.",
    ],
    keywords: ["password", "change password", "account", "profile", "username", "reset"],
  },

  // ── The assistant itself ──────────────────────────────────────────────────
  {
    id: "assistant-how-it-works",
    category: "account",
    question: "How does SMART Buddy work?",
    answer: [
      "SMART Buddy is a built-in FAQ, not an AI chatbot. Every answer ships with SMART, so it works even when the internet or EnrollPro is offline.",
      "Tap the mascot to open the FAQ, or choose Take the quick tour for a short screenshot walkthrough of the teacher portal.",
      "Nothing you type is sent to an AI service. The search only filters the built-in answers on this page.",
    ],
    keywords: ["assistant", "help", "faq", "ai", "chat", "chatbox", "privacy", "offline", "how it works"],
  },
  {
    id: "assistant-tour",
    category: "account",
    question: "How do I take the quick tour?",
    answer: [
      "Tap the SMART Buddy mascot in the bottom-right corner. The first time, the quick tour opens automatically.",
      "Each step shows a screenshot with everything blurred except the part to look at. SMART Buddy types the explanation beside it — use Next or the arrow keys to move.",
      "You can replay it anytime from Take the quick tour in the assistant panel. The tour is optional; the FAQ is always available.",
    ],
    keywords: ["tour", "tutorial", "guide", "walkthrough", "onboarding", "screenshot", "quick tour", "replay"],
  },
];

/**
 * One screenshot + spotlight per answer. Images are shared across related
 * answers; only the spotlight changes, so the bundle stays small and the
 * example always points at the exact control being explained.
 */
const EXAMPLE_BY_ID: Record<string, FaqExample> = {
  "grades-submit": {
    image: "tutorial/02-class-records.jpg",
    alt: "Class Records page with subject cards",
    highlight: { x: 21.5, y: 35, w: 76.5, h: 53, label: "Open a class" },
    caption: "Pick your subject card on the Class Records page.",
  },
  "grades-how-computed": {
    image: "tutorial/06-class-record.jpg",
    alt: "Class record header with WW, PT, and TA weights",
    highlight: { x: 26, y: 24.5, w: 38, h: 3.5, label: "Effective weights" },
    caption: "The class record shows the WW / PT / TA weights and the computed columns.",
  },
  "grades-locked": {
    image: "tutorial/07-class-record-locked.jpg",
    alt: "Locked class record with a read-only banner",
    highlight: { x: 23.5, y: 41, w: 73, h: 5, label: "Lock banner" },
    caption: "A locked term shows a read-only banner and a Request Access action.",
  },
  "grades-edit-request": {
    image: "tutorial/07-class-record-locked.jpg",
    alt: "Request Access button on a locked class record",
    highlight: { x: 86, y: 41.5, w: 9, h: 4.5, label: "Request Access" },
    caption: "Use Request Access on the locked class record to open a correction window.",
  },
  "grades-initial-vs-quarterly": {
    image: "tutorial/06-class-record.jpg",
    alt: "Class ledger with WW, PT, and grade columns",
    highlight: { x: 23.5, y: 44, w: 74, h: 9, label: "Score columns" },
    caption: "WW, PT, and QA feed the initial grade; the grade column shows the transmuted value.",
  },
  "grades-rotation": {
    image: "tutorial/06-class-record.jpg",
    alt: "Term selector at the top of a class record",
    highlight: { x: 60.5, y: 12, w: 35.5, h: 4.5, label: "Term selector" },
    caption: "Switch terms at the top. A rotation subject only appears in its own term.",
  },
  "grades-blank": {
    image: "tutorial/06-class-record.jpg",
    alt: "Score rows with maximum scores",
    highlight: { x: 23.5, y: 53, w: 60, h: 25, label: "Scores & maximums" },
    caption: "Every score needs a maximum. Missing entries keep the computed grade incomplete.",
  },
  "grades-excel": {
    image: "tutorial/06-class-record.jpg",
    alt: "Excel download and import buttons on a class record",
    highlight: { x: 24, y: 29.5, w: 32, h: 6, label: "Excel tools" },
    caption: "Download the pre-filled Excel or import a filled copy from this toolbar.",
  },
  "grades-aims": {
    image: "tutorial/06-class-record.jpg",
    alt: "Connect AIMS button on a class record",
    highlight: { x: 24, y: 29.5, w: 9, h: 6, label: "Connect AIMS" },
    caption: "Connect the class to an AIMS course to import assessment scores.",
  },
  "grades-clear": {
    image: "tutorial/06-class-record.jpg",
    alt: "Clear Scores button in the class ledger",
    highlight: { x: 85, y: 45, w: 10, h: 5, label: "Clear scores" },
    caption: "Clear Scores resets the selected term. Locked or finalized records disable it.",
  },
  "grades-inherited": {
    image: "tutorial/06-class-record.jpg",
    alt: "Class record header with class and teacher details",
    highlight: { x: 23.5, y: 24.5, w: 37, h: 4, label: "Class details" },
    caption: "Inherited grades and reassignment details appear near the class header.",
  },
  "attendance-take": {
    image: "tutorial/03-attendance.jpg",
    alt: "Daily attendance roster with Present, Absent, Late, and Excused controls",
    highlight: { x: 21.5, y: 45, w: 76.5, h: 55, label: "Daily attendance" },
    caption: "Mark P, A, L, or E for each learner, add a remark, then save.",
  },
  "attendance-missing": {
    image: "tutorial/01-dashboard.jpg",
    alt: "Teacher sidebar with the Attendance menu",
    highlight: { x: 0.5, y: 10.5, w: 19, h: 57.5, label: "Attendance menu" },
    caption: "Attendance only appears for teachers with an advisory class.",
  },
  "attendance-fix": {
    image: "tutorial/03-attendance.jpg",
    alt: "Attendance date picker and save controls",
    highlight: { x: 60, y: 45, w: 38, h: 6, label: "Date & Save" },
    caption: "Pick an earlier date, correct the marks, then save again.",
  },
  "attendance-reports": {
    image: "tutorial/03-attendance.jpg",
    alt: "Attendance summary cards for the month",
    highlight: { x: 21.5, y: 25, w: 76.5, h: 15, label: "Monthly stats" },
    caption: "Attendance Reports turns saved marks into monthly SF2 totals.",
  },
  "advisory-view": {
    image: "tutorial/04-advisory.jpg",
    alt: "My Advisory overview card with section and learner counts",
    highlight: { x: 21.5, y: 10.5, w: 76.5, h: 28, label: "Advisory overview" },
    caption: "My Advisory shows your section, learner count, and assigned teacher.",
  },
  "advisory-sf9": {
    image: "tutorial/04-advisory.jpg",
    alt: "Printables tab in My Advisory",
    highlight: { x: 48, y: 47.2, w: 24, h: 6, label: "Printables" },
    caption: "Use Printables for SF9 progress reports and term cards.",
  },
  "advisory-observed-values": {
    image: "tutorial/04-advisory.jpg",
    alt: "Observed Values tab in My Advisory",
    highlight: { x: 72.5, y: 47.2, w: 24, h: 6, label: "Observed Values" },
    caption: "Rate the core values per term under Observed Values.",
  },
  "advisory-empty": {
    image: "tutorial/01-dashboard.jpg",
    alt: "Teacher sidebar with My Advisory",
    highlight: { x: 0.5, y: 10.5, w: 19, h: 57.5, label: "My Advisory" },
    caption: "If EnrollPro has not assigned you as an adviser, the advisory page stays empty.",
  },
  "records-forms": {
    image: "tutorial/10-school-forms.jpg",
    alt: "Registrar School Forms list with SF1, SF2, SF5, and SF6",
    highlight: { x: 23.5, y: 43, w: 73, h: 26, label: "School forms" },
    caption: "The registrar's School Forms page lists the class and school-wide forms.",
  },
  "records-sf10": {
    image: "tutorial/11-student-forms.jpg",
    alt: "Student Forms tab with SF9 and SF10",
    highlight: { x: 60, y: 43.5, w: 36, h: 4.5, label: "SF10" },
    caption: "SF10 Permanent Record is under Student Forms.",
  },
  "records-prior-year": {
    image: "tutorial/10-school-forms.jpg",
    alt: "School year filter on the School Forms page",
    highlight: { x: 23.5, y: 34, w: 23, h: 5.5, label: "School year" },
    caption: "Switch the school year filter to load prior-year forms.",
  },
  "records-print": {
    image: "tutorial/10-school-forms.jpg",
    alt: "Preview and Print actions for school forms",
    highlight: { x: 23.5, y: 43, w: 73, h: 26, label: "Preview / Print" },
    caption: "Each form row has Preview and Print actions.",
  },
  "sync-offline": {
    image: "tutorial/12-offline.jpg",
    alt: "Offline banner at the top of the teacher dashboard",
    highlight: { x: 21.7, y: 7, w: 76.2, h: 3.5, label: "Offline banner" },
    caption: "SMART shows an offline banner and keeps working from local data.",
  },
  "sync-stale-classes": {
    image: "tutorial/02-class-records.jpg",
    alt: "Class Records search and class cards",
    highlight: { x: 21.5, y: 23, w: 76.5, h: 12, label: "Refresh class list" },
    caption: "Reload Class Records or use Sync from EnrollPro on My Advisory.",
  },
  "sync-readonly": {
    image: "tutorial/01-dashboard.jpg",
    alt: "Integrated Systems section in the teacher sidebar",
    highlight: { x: 0.5, y: 64, w: 19, h: 16, label: "Integrated systems" },
    caption: "EnrollPro, ATLAS, and AIMS are read-only sources for SMART.",
  },
  "account-portals": {
    image: "tutorial/09-login.jpg",
    alt: "Teacher sign-in page",
    highlight: { x: 65.5, y: 23, w: 29, h: 53, label: "Teacher login" },
    caption: "Teachers use the teacher login; admin and registrar have their own portals.",
  },
  "account-session": {
    image: "tutorial/09-login.jpg",
    alt: "Sign In button on the teacher login",
    highlight: { x: 67.5, y: 68, w: 25, h: 5, label: "Sign in" },
    caption: "If the session expires, sign in again with your school account.",
  },
  "account-password": {
    image: "tutorial/09-login.jpg",
    alt: "Forgot password help on the teacher login",
    highlight: { x: 72, y: 65.5, w: 17, h: 3.5, label: "Password help" },
    caption: "Password resets go through the system admin or the source system.",
  },
  "assistant-how-it-works": {
    image: "tutorial/05-helper.jpg",
    alt: "SMART Buddy FAQ panel",
    highlight: { x: 66.5, y: 21.5, w: 31.5, h: 76, label: "SMART Buddy" },
    caption: "SMART Buddy is a built-in FAQ. Search or open an answer for a screenshot.",
  },
  "assistant-tour": {
    image: "tutorial/05-helper.jpg",
    alt: "Take the 60-second tour banner in SMART Buddy",
    highlight: { x: 67, y: 52, w: 30.5, h: 9, label: "Quick tour" },
    caption: "Use this banner to replay the screenshot walkthrough.",
  },
};

const CATEGORY_FALLBACK: Record<FaqCategoryId, FaqExample> = {
  grading: EXAMPLE_BY_ID["grades-submit"],
  attendance: EXAMPLE_BY_ID["attendance-take"],
  advisory: EXAMPLE_BY_ID["advisory-view"],
  records: EXAMPLE_BY_ID["records-forms"],
  sync: EXAMPLE_BY_ID["sync-offline"],
  account: EXAMPLE_BY_ID["account-portals"],
};

export const FAQ_ENTRIES: FaqEntry[] = RAW_FAQ_ENTRIES.map((entry) => ({
  ...entry,
  example: EXAMPLE_BY_ID[entry.id] ?? CATEGORY_FALLBACK[entry.category],
}));

const normalize = (value: string) =>
  value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

/**
 * Rank FAQ entries for a free-text query. An empty query returns everything in
 * curated order. Question matches outrank keyword matches, which outrank
 * answer matches. All query tokens must hit something for a result to qualify.
 */
export function searchFaqs(query: string, category: FaqCategoryId | "all" = "all"): FaqEntry[] {
  const scope = category === "all" ? FAQ_ENTRIES : FAQ_ENTRIES.filter((e) => e.category === category);
  const q = normalize(query).trim();
  if (!q) return scope;

  const tokens = q.split(/\s+/).filter((t) => t.length > 1);
  if (tokens.length === 0) return scope;

  const scored = scope
    .map((entry) => {
      const question = normalize(entry.question);
      const keywords = normalize(entry.keywords.join(" "));
      const answer = normalize(entry.answer.join(" "));
      let score = 0;
      let hits = 0;

      for (const token of tokens) {
        let tokenScore = 0;
        if (question.includes(token)) tokenScore += 6;
        if (keywords.includes(token)) tokenScore += 4;
        if (answer.includes(token)) tokenScore += 1;
        if (tokenScore > 0) hits += 1;
        score += tokenScore;
      }

      // Require every meaningful token to hit somewhere, so "grade lock" does
      // not return every grading entry.
      if (hits < tokens.length) return { entry, score: 0 };
      if (question.startsWith(q)) score += 8;
      if (question.includes(q)) score += 4;
      return { entry, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  return scored.map((item) => item.entry);
}
