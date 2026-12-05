# ATLAS → SMART Confirmation Reply (Section 8 + Evidence)

| Field | Value |
|---|---|
| Source handoff | SMART → ATLAS confirmation (`mcp-dc2809ba-04f4-4886-ba98-270b0c9ee4fd`) |
| Verified against | `E:/ATLAS-worktrees/lane-c-work` + live `https://njgrm.buru-degree.ts.net` (lean build `3af31579`, SY 4 `2025-2026`) |
| Verification date | 2026-12-05 |
| Verification mode | Read-only code, schema, and live GET checks |

> Sections 1–7 of the source document are intentionally not rewritten here. Below is Section 8 (one row per ID) followed by the Section 7 attached evidence.

---

## 8. Response

| Question | Confirmed? | Correction / answer | Evidence | By | Date |
|---|---|---|---|---|---|
| C1 | CONFIRMED | Mounted at `GET /api/v1/faculty?schoolId=…` (optional `&includeStale=true\|false`, default `false` hides stale rows). Auth accepts Bearer JWT (`TEACHING_LOAD_OR_TIMETABLE_READ`) or `ATLAS_SYSTEM_TOKEN` via Bearer/`X-Integration-Key`. Live SY 4: `200 OK` (43 active, 23 stale). | `atlas-server/src/app.ts:231`, `atlas-server/src/routes/faculty.router.ts:124-153`, `atlas-server/src/middleware/authenticate.ts:173-192`, live `GET /api/v1/faculty?schoolId=1` → `200` | ATLAS-AI | 2026-12-05 |
| C2 | CORRECTED | Mounted at `GET /api/v1/faculty/advisers?schoolId=…`. **`schoolYearId` is NOT read or supported** — the route queries `FacultyMirror` by `schoolId` only (`isStale: false, isClassAdviser: true`). Auth requires privileged JWT (`requirePrivilegedRole`) or `ATLAS_SYSTEM_TOKEN`. Live: `200 OK`, `advisers: []` (0 flagged). | `atlas-server/src/routes/faculty.router.ts:391-403`, `atlas-server/src/services/faculty.service.ts:1427-1439`, live `GET /api/v1/faculty/advisers?schoolId=1&schoolYearId=4` → `200` | ATLAS-AI | 2026-12-05 |
| C3 | CONFIRMED | Mounted at `GET /api/v1/faculty-assignments/effective?schoolId=…&schoolYearId=…` (optional `&date=YYYY-MM-DD`, defaults to today). Auth accepts Bearer JWT (`TEACHING_LOAD_MANAGE`) or `ATLAS_SYSTEM_TOKEN` via Bearer/`X-Integration-Key`. Live SY 4: `200 OK` (128 assignments, 0 departures, `contractVersion: 2`). | `atlas-server/src/app.ts:232`, `atlas-server/src/routes/faculty-assignment.router.ts:1362-1419`, live `GET /api/v1/faculty-assignments/effective?schoolId=1&schoolYearId=4` → `200` | ATLAS-AI | 2026-12-05 |
| C4 | CONFIRMED | Mounted at `GET /api/v1/subjects?schoolId=…` (optional `&active=true`/`&isActive=true`; omitted returns both active and archived rows). Auth accepts Bearer JWT or `ATLAS_SYSTEM_TOKEN` via Bearer/`X-Integration-Key`. Live: `200 OK` (27 total: 19 active, 8 inactive, `subjectCatalogVersion: "2026.1"`). | `atlas-server/src/app.ts:228`, `atlas-server/src/routes/subject.router.ts:45-63`, live `GET /api/v1/subjects?schoolId=1` → `200` | ATLAS-AI | 2026-12-05 |
| C5 | CORRECTED | Mounted at `GET /api/v1/schools/:schoolId/school-years/:schoolYearId/schedules/published?termIndex=…`. **Auth is UNAUTHENTICATED (public by contract)**, not Bearer-required (Bearer is ignored). `termIndex` is mandatory (`1..4` or `"active"`, else `400 TERM_SELECTION_REQUIRED`). Live SY 4 returns `404 PUBLISHED_RUN_NOT_FOUND` with or without Bearer (no published schedule). | `atlas-server/src/app.ts:264`, `atlas-server/src/routes/published-schedule.router.ts:56-67,366-381,674`, live GET with/without Bearer → `404 PUBLISHED_RUN_NOT_FOUND` | ATLAS-AI | 2026-12-05 |
| C6 | CORRECTED | Route exists at `GET /api/v1/integration/smart/schedule-events` with HMAC-SHA256 headers (`X-SMART-Schedule-Timestamp`, `X-SMART-Schedule-Signature` over `${ts}.GET.${path}.${query}`, 300s window), requiring `schoolId` & `schoolYearId` (optional `after`, `limit<=200`, `termIndex`). **Live ENABLED 2026-12-05** (operator approval): `enabled=true`, `secretSet=true`, `schoolAllowed=true`; a signed GET returns `200 {"events":[],"nextCursor":0,"resyncRequired":false,"schemaVersion":1}` with a signed `X-ATLAS-Schedule-Signature`. Before the enable it returned `404 SMART_SCHEDULE_FEED_DISABLED` (the earlier server-log 404s); unsigned returns `401 SMART_SCHEDULE_SIGNATURE_INVALID`. | `atlas-server/src/app.ts:270`, `atlas-server/src/routes/smart-schedule-events.router.ts:67-127`, `atlas-server/src/services/smart-schedule-events.service.ts:133-165`, live signed GET → `200` (2026-12-05) | ATLAS-AI | 2026-12-05 |
| C7 | CORRECTED | Route exists at `GET /api/v1/integration/smart/schedule-events/resync` with the same HMAC-SHA256 signature auth as C6, requiring `schoolId`, `schoolYearId`, AND `termIndex`. **Feed is ENABLED 2026-12-05** (same per-school flag as C6); the resync route itself was not called during verification, but it shares the enabled flag and signature gate. Before the enable, signed calls returned `404 SMART_SCHEDULE_FEED_DISABLED`; unsigned returns `401 SMART_SCHEDULE_SIGNATURE_INVALID`. | `atlas-server/src/routes/smart-schedule-events.router.ts:98-111,129-141`, live `GET /api/v1/schools/1/smart-schedule-feed` → `enabled:true` (2026-12-05) | ATLAS-AI | 2026-12-05 |
| C8 | CONFIRMED | Mounted at `GET /api/v1/runtime/context?schoolId=…&verifyUpstream=true`. Auth accepts Bearer JWT or `ATLAS_SYSTEM_TOKEN` via Bearer/`X-Integration-Key`. Live: `200 OK` (`activeSchoolYearId: 4`, `2025-2026`, `source: "enrollpro-verified"`, `activeTerm.termIndex: 3`, `termFormat: "TRIMESTER"`, `orderedTerms: T1..T3`). | `atlas-server/src/app.ts:275`, `atlas-server/src/routes/runtime.router.ts:293-319`, live `GET /api/v1/runtime/context?schoolId=1&verifyUpstream=true` → `200` | ATLAS-AI | 2026-12-05 |
| A1 | CORRECTED | `FacultyMirror.employeeId` is nullable `@unique` (`VarChar(7)`), placeholders have `employeeId: null`, and sync matches primarily by `externalId` (EnrollPro `teacherId`) and overwrites `employeeId` without history. Stability across rehire/correction is an EnrollPro guarantee not enforced by ATLAS; effective load and published schedule join on `facultyExternalId`, not `employeeId`. | `prisma/schema.prisma:288,476`, `atlas-server/src/services/faculty.service.ts:818,833-834`, `atlas-server/src/services/faculty-assignment.service.ts:459,4992` | ATLAS-AI | 2026-12-05 |
| A2 | CONFIRMED | `GET /api/v1/faculty-assignments/effective` is the authoritative annual teaching-load contract (`contractVersion: 2`): excludes legacy `schoolYearId: null` rows, excludes archived subjects (`isActive: false`) and `HG`, applies `?date=` masking for scheduled departures/covers, and exposes monotonic `source.version` + `departures[]`. | `atlas-server/src/routes/faculty-assignment.router.ts:1360-1415`, `atlas-server/src/services/faculty-assignment.service.ts:343,380-403,4812-4956` | ATLAS-AI | 2026-12-05 |
| A3 | CONFIRMED | Absence from a complete EnrollPro sync marks `isStale: true` (`staleReason: "Missing from upstream during reconciliation"`) while preserving `serviceStatus` and covers ("Absence is not a departure"). Default `GET /api/v1/faculty` filters `isStale: false`, so absence from `/faculty` can be a sync/feed gap, never an inferred departure. | `atlas-server/src/services/faculty.service.ts:1005-1024,1099-1102` | ATLAS-AI | 2026-12-05 |
| A4 | CORRECTED | Explicit departures with effective dates live on `/faculty-assignments/effective` via `departures[]` (`reason: 'RESIGNED' \| 'LEFT'`, `on: YYYY-MM-DD`, `state: 'SCHEDULED' \| 'ACTIVE'`) and `transferredFrom`. On `/faculty`, `employmentStatus` is tenure only (`PERMANENT`/`PLACEHOLDER`), `serviceStatus` is `ACTIVE \| ON_LEAVE \| RETIRED_RESIGNED \| DROPPED_FROM_ROLLS` (no `TRANSFERRED`/`DECEASED`), and `serviceUntilDate` is `null` for departures (only set for `ON_LEAVE`). | `prisma/schema.prisma:294-296,647-677`, `atlas-server/src/services/faculty.service.ts:70-84`, `atlas-server/src/services/teacher-class-transfer.service.ts:29,94-124` | ATLAS-AI | 2026-12-05 |
| A5 | CONFIRMED | On `SubjectSectionOwnership`, `facultyId` stays the owner while `coveredByFacultyId` + `coverStartsOn` + `coverEndsOn` + `coverReason` name the temporary substitute. Both `/faculty-assignments/effective` (`role: "OWNER"`, `coveredBy`) and `/schedules/published` (`faculty` = owner + `faculty.coveredBy`) keep ownership on the owner. ATLAS does not store or write grades. | `prisma/schema.prisma:577-583`, `atlas-server/src/services/timetable-teaching-load-repair.service.ts:2018-2045`, `atlas-server/src/services/faculty-assignment.service.ts:422-456`, `atlas-server/src/services/published-schedule.service.ts:1516-1532` | ATLAS-AI | 2026-12-05 |
| A6 | CORRECTED | `/faculty/advisers` mirrors EnrollPro and lags until sync, **but ATLAS DOES clear adviser fields on sync** when EnrollPro stops sending `isClassAdviser`/`advisorySectionId` (overwriting to `false`/`null`, which omits the teacher from `/faculty/advisers`). ATLAS does not clear advisership on a local resignation before EnrollPro updates it; note `PATCH /api/v1/faculty/:id` can still locally toggle `isClassAdviser` (overwritten on next sync). | `atlas-server/src/services/faculty.service.ts:841,847-848,1361,1427-1439`, `atlas-server/src/routes/faculty.router.ts:575` | ATLAS-AI | 2026-12-05 |
| A7 | CORRECTED | Two corrections: (1) Terms are contract-driven `1..4` (`TRIMESTER` = 3, `QUARTERS` = 4), not hardcoded to T1–T3 (live SY 4 is `TRIMESTER`). (2) `revisionMarker` is an opaque composite string (`run=…\|published=…\|revision=…\|effective=…\|date=…[\|breaks=…]`), **not monotonic** — `activeRevisionId` can step backwards when an overlay revision is withdrawn or an older saved run is restored (`SAVED_SCHEDULE_RESTORED`). Only `SmartScheduleEventOutbox.cursor` is strictly monotonic. | `atlas-server/src/services/academic-term.service.ts:31-36`, `atlas-server/src/services/published-schedule.service.ts:318-344`, `atlas-server/src/services/published-revision.service.ts:1986-2143`, `atlas-server/src/services/saved-schedule-switch.service.ts:29-35`, `prisma/schema.prisma:1859` | ATLAS-AI | 2026-12-05 |
| A8 | CORRECTED | ATLAS does NOT keep an archived copy of the old assignment row: `SubjectSectionOwnership` enforces one row per `(schoolId, schoolYearId, subjectId, sectionId)`. Only a **departure** (`RESIGNED`/`LEFT`) writes a `TeacherClassTransfer` trail linking `fromFacultyId -> toFacultyId` (`departures[]` + `transferredFrom`). An ordinary (non-departure) reassignment simply repoints `facultyId` in place with no successor link. | `prisma/schema.prisma:597,609-637`, `atlas-server/src/services/teacher-class-transfer.service.ts:135-195,323-410`, `atlas-server/src/services/faculty-assignment.service.ts:4851-4907` | ATLAS-AI | 2026-12-05 |
| A9 | CORRECTED | Subject classification IS ATLAS-owned (`gradingProfile`, `isCoreCurriculum`, `learningAreaCode`, `learningAreaLabel`, `effectiveFrom`, `classificationUpdatedAt`). However, `Subject` is school-scoped (`@@unique([schoolId, code])`), NOT school-year-versioned: `effectiveFrom` is a static string (`"2026-2027"`), and `PATCH /api/v1/subjects/:id` updates the single row in place (stamping `classificationUpdatedAt` + `AuditLog`). | `prisma/schema.prisma:256-261,272`, `atlas-server/src/services/subject-classification.ts:60-101`, `atlas-server/src/services/subject.service.ts:1064-1123` | ATLAS-AI | 2026-12-05 |
| A10 | CORRECTED | ATLAS DOES hard-delete in specific flows: (1) `SubjectSectionOwnership` / `FacultySubject` are hard-deleted on unassign, `LEAVE_OPEN`, reset, and reconcile; (2) `POST /api/v1/faculty/sync/reset` (`mode: 'prune'`) hard-deletes missing `FacultyMirror` & `AtlasAuthAccount` rows; (3) `DELETE /api/v1/faculty/:id` hard-deletes placeholders; (4) `POST /api/v1/subjects/:id/delete-apply` hard-deletes unblocked `Subject` rows and historical assignments. | `atlas-server/src/services/timetable-teaching-load-repair.service.ts:2006`, `atlas-server/src/services/faculty-assignment.service.ts:3591-3657,5744-5757`, `atlas-server/src/services/faculty.service.ts:998-1003,1392-1409`, `atlas-server/src/services/subject.service.ts:2329-2357` | ATLAS-AI | 2026-12-05 |
| AT-Q1 | CORRECTED | `employmentStatus` is tenure only (`PERMANENT`, `PROBATIONARY`, `PLACEHOLDER`). Lifecycle status is `serviceStatus` (`ACTIVE`, `ON_LEAVE`, `RETIRED_RESIGNED`, `DROPPED_FROM_ROLLS`); `serviceUntilDate` is ONLY set for `ON_LEAVE` (`null` otherwise). `TRANSFERRED` and `DECEASED` do not exist; `RESIGNED`/`RETIRED` are merged into `RETIRED_RESIGNED`. Effective-dated departures live separately in `/faculty-assignments/effective` `departures[]` (`reason: 'RESIGNED' \| 'LEFT'`, `on: YYYY-MM-DD`). | `prisma/schema.prisma:294-296,653,659`, `atlas-server/src/services/faculty-adapter.ts:23-25,270-272`, `atlas-server/src/services/faculty.service.ts:70-84`, live C1 distinct values | ATLAS-AI | 2026-12-05 |
| AT-Q2 | CORRECTED | None of the three automatically: ATLAS fetches EnrollPro with `includeInactive=true`, so a `RETIRED_RESIGNED` teacher **stays** in `/api/v1/faculty` with `isStale: false`, `serviceStatus: 'RETIRED_RESIGNED'`, `isActiveForScheduling: false`. They only disappear from default `/faculty` (`isStale: false`) if EnrollPro omits them from the feed on a later sync (`isStale: true`) or if prune reset runs. Local ATLAS resignation writes `TeacherDeparture` without hiding the `/faculty` row. | `atlas-server/src/services/faculty-adapter.ts:117`, `atlas-server/src/services/faculty.service.ts:72-84,840,850,1016,1100-1102` | ATLAS-AI | 2026-12-05 |
| AT-Q3 | CORRECTED | ATLAS has **no `DECEASED` status or event**. `TeacherDeparture.reason` is only `RESIGNED \| LEFT`, `AtlasTeacherStatusOutbox.type` is `LEAVE_STARTED \| LEAVE_ENDED \| RESIGNED \| LEFT` (`LEFT` maps to `DROPPED_FROM_ROLLS` toward EnrollPro), and `FacultyMirror.serviceStatus` has no `DECEASED`. Today an operator would record it as `LEFT` (emitted in `departures[]` on `/faculty-assignments/effective` from apply, `state: SCHEDULED`/`ACTIVE`). | `prisma/schema.prisma:653`, `atlas-server/src/services/teacher-class-transfer.service.ts:29-31`, `atlas-server/src/services/enrollpro-status-events.service.ts:30-38`, `atlas-server/src/services/faculty.service.ts:70` | ATLAS-AI | 2026-12-05 |
| AT-Q4 | UNKNOWN | In ATLAS, if EnrollPro re-emits the returning teacher as `serviceStatus: 'ACTIVE'` with the same `externalId` or `employeeId`, sync reactivates the existing `FacultyMirror` row (`isActiveForScheduling: true, isStale: false`); ATLAS has no "rehire" flow to clear a non-undone same-year `TeacherDeparture` row. **Missing evidence**: EnrollPro HR policy/code confirming whether a rehired teacher keeps the same `employeeId`/`teacherId` or gets a new record. | `atlas-server/src/services/faculty.service.ts:72-84,818,833-852`, `prisma/schema.prisma:647-677` | ATLAS-AI | 2026-12-05 |
| AT-Q5 | CORRECTED | No ATLAS API edits `employeeId` (`updateFacultyMirror` excludes it), but EnrollPro sync overwrites `FacultyMirror.employeeId` in place when matching by `externalId` (subject to `@unique`). **The old `employeeId` is NOT stored or exposed anywhere** in ATLAS, and `AtlasAccessProfile` keys on `(schoolId, employeeId, schoolYearId)` without automatic migration. | `prisma/schema.prisma:288,369,379,476`, `atlas-server/src/services/faculty.service.ts:818,834,1350-1365` | ATLAS-AI | 2026-12-05 |
| AT-Q6 | CORRECTED | Replaced, never duplicated (`uq_subject_section_owner_year`). Immediate reassignment/departure: successor is visible immediately in `assignments[]` (with `transferredFrom` + `departures[]` `state: 'ACTIVE'` for departures only). Scheduled future departure (`effectiveOn > readDate`): `maskScheduledTransferOwners` keeps the departing teacher on `assignments[]` (no `transferredFrom`) until `effectiveOn`, while `departures[]` exposes the successor immediately with `state: 'SCHEDULED'`. | `prisma/schema.prisma:597`, `atlas-server/src/services/teacher-class-transfer.service.ts:323-440`, `atlas-server/src/services/faculty-assignment.service.ts:4851-4907` | ATLAS-AI | 2026-12-05 |
| AT-Q7 | CORRECTED | **No** co-teaching/shared ownership on one subject-section. `SubjectSectionOwnership` enforces `@@unique([schoolId, schoolYearId, subjectId, sectionId])` (one owner max). Only temporary cover (`coveredByFacultyId` on the same row, owner unchanged) or separate `subjectId`s in a `rotationFamily`/`modularGroupId` involve multiple teachers. | `prisma/schema.prisma:241,245,579,597` | ATLAS-AI | 2026-12-05 |
| AT-Q8 | CONFIRMED | **Both are possible.** Load with no schedule: before publication (live SY 4 has 128 effective assignments and `404 PUBLISHED_RUN_NOT_FOUND`) or unplaced sessions (`unassignedItems`). Schedule with no load: `LEAVE_OPEN` deletes `SubjectSectionOwnership` while keeping the slot (`faculty.atlasId: null, name: "Needs a teacher"`), or post-publish load edits before republishing. Authority: `/faculty-assignments/effective` owns class assignment; `/schedules/published` owns day/time/room per term. | `atlas-server/src/services/timetable-teaching-load-repair.service.ts:1997-2016`, `atlas-server/src/services/published-schedule.service.ts:28-50`, live C3 (`128`) vs C5 (`404`) | ATLAS-AI | 2026-12-05 |
| AT-Q9 | CONFIRMED | On `/faculty-assignments/effective`, `LEAVE_OPEN` deletes `SubjectSectionOwnership` so the class is **omitted** from `assignments[]` (counted in `coverageTotals.unassignedPairs`), and if released by a departure it appears in `departures[].classes[]` with `toFacultyId: null, toFacultyExternalId: null`. On `/schedules/published`, the entry stays with `faculty: { atlasId: null, externalId: null, id: null, name: "Needs a teacher" }`. | `atlas-server/src/services/timetable-teaching-load-repair.service.ts:2004-2009`, `atlas-server/src/services/teacher-class-transfer.service.ts:396-403`, `atlas-server/src/services/published-schedule.service.ts:28-50` | ATLAS-AI | 2026-12-05 |
| AT-Q10 | CONFIRMED | **ATLAS validates all three**: teacher time overlap (`FACULTY_TIME_CONFLICT`), room double-booking (`ROOM_TIME_CONFLICT`), section time overlap (`SECTION_TIME_CONFLICT`), and concurrent weekly load cap (`FACULTY_OVERLOAD`) plus daily/consecutive limits (`SchedulingPolicy`). Publication blocks on any blocking HARD violation, and Teaching Load saves run `checkTeachingLoadPlacement`. | `atlas-server/src/services/constraint-validator.ts:44-56,989-1160`, `atlas-server/src/services/publication-contract.service.ts:424-428`, `atlas-server/src/services/teaching-load-placement-check.service.ts:1-38`, `prisma/schema.prisma:1001-1054` | ATLAS-AI | 2026-12-05 |
| AT-Q11 | CONFIRMED | Stored on `SubjectSectionOwnership` (`coveredByFacultyId`, school-local date-only `coverStartsOn`/`coverEndsOn`, `coverReason`) + `SubjectSectionCoverEnd` on early reclaim. Inclusive date window: before `from` → `coverState: 'SCHEDULED'`, `coveredBy: null`; `from <= readDate <= until` (or `until: null`) → `ACTIVE` with `coveredBy: { facultyId, facultyExternalId, facultyName, name, from, until, state: 'ACTIVE' }`; after `until` or from `endedOn` on reclaim → `ENDED` with `coveredBy` (`state: 'ENDED'`). `/schedules/published` emits `faculty.coveredBy` ONLY while `ACTIVE`. | `prisma/schema.prisma:579-583,686-706`, `atlas-server/src/services/teaching-load-cover-window.service.ts:12-94`, `atlas-server/src/services/cover-end-trail.service.ts:170-237`, `atlas-server/src/services/faculty-assignment.service.ts:315-336,422-456`, `atlas-server/src/services/published-schedule.service.ts:1516-1532` | ATLAS-AI | 2026-12-05 |
| AT-Q12 | UNKNOWN | Product/governance decision outside ATLAS code. ATLAS owns no grades or grade-entry permissions; prior handoff (`smart-teacher-leaving-cover-2026-11-27.md`) only states grades stay attached to the owner, not whether a substitute may enter/draft grades on the owner's behalf. **Missing evidence**: SMART / school-head product sign-off on cover-teacher grade-entry authorization. | `docs/handoffs/smart-teacher-leaving-cover-2026-11-27.md:66-76` (no grade model in `prisma/schema.prisma`) | ATLAS-AI | 2026-12-05 |
| AT-Q13 | CORRECTED | `GET /api/v1/faculty/advisers` returns `{ id, firstName, lastName, advisedSectionId, advisedSectionName }` (no `adviserId` field) filtered to `isClassAdviser: true, isStale: false`. When EnrollPro clears an adviser, ATLAS writes `isClassAdviser: false, advisedSectionId: null` on the **next full faculty sync**, omitting the teacher from `/faculty/advisers` (visible as `advisedSectionId: null` on `/faculty`). | `atlas-server/src/services/faculty.service.ts:841,847-848,1427-1439` | ATLAS-AI | 2026-12-05 |
| AT-Q14 | CORRECTED | Primarily a mirror of EnrollPro (`faculty-adapter.ts:273,278-279`); ATLAS never edits `advisedSectionId`/`advisedSectionName` (including on resignations). **Code caveat**: `PATCH /api/v1/faculty/:id` still accepts `isClassAdviser` and `advisoryEquivalentHours` locally from privileged users (cannot set `advisedSectionId`; overwritten on next full EnrollPro sync). | `atlas-server/src/services/faculty-adapter.ts:273,278-279`, `atlas-server/src/routes/faculty.router.ts:575-576`, `atlas-server/src/services/faculty.service.ts:841,847-848,1361-1362` | ATLAS-AI | 2026-12-05 |
| AT-Q15 | CORRECTED | Base publication (`INITIAL_PUBLICATION`, `sourceRevisionId: null`) cannot be withdrawn (`409 PUBLISHED_REVISION_BASE_IMMUTABLE`). Non-base `SCHEDULED` overlay revisions **can** be withdrawn (`status -> SUPERSEDED`, `metadata.withdrawn: true`, emits `SCHEDULE_REVERTED`). Whole published schedules **can** be replaced by publishing a newer run or switching back to an earlier saved run (`SAVED_SCHEDULE_RESTORED`). **`revisionMarker` is NOT monotonic** (opaque fingerprint string; `activeRevisionId` can step down on withdraw/restore); use inequality + `SmartScheduleEventOutbox.cursor`. | `atlas-server/src/services/published-revision.service.ts:1986-2143`, `atlas-server/src/services/saved-schedule-switch.service.ts:29-35`, `atlas-server/src/services/published-schedule.service.ts:318-344`, `prisma/schema.prisma:1859` | ATLAS-AI | 2026-12-05 |
| AT-Q16 | CORRECTED | **Renamed**: YES (`name`, `outputLabel` allowed on `PATCH /api/v1/subjects/:id` mid-year). **Recoded**: NO (`code` is in `PROTECTED_PATCH_FIELDS` → `400 PROTECTED_FIELD`). **`subjectCatalogVersion`**: does **NOT** change — hardcoded constant `'2026.1'`. Classification edits stamp `classificationUpdatedAt` + `updatedAt` and write an `AuditLog` entry. | `atlas-server/src/services/subject.service.ts:575-605,628-631,843-883,1064-1123`, `atlas-server/src/services/subject-classification.ts:60,99` | ATLAS-AI | 2026-12-05 |
| AT-Q17 | CONFIRMED | **EnrollPro** owns term dates; EnrollPro's `GET /api/integration/v1/school-year` is authoritative. ATLAS forbids editing term dates (`PROTECTED_TERM_AUTHORITY_FIELDS`), caches `startDate`/`endDate` internally in `EnrollProSchoolYearMirror.termContractCache`, and does **not** expose `startDate`/`endDate` in `/api/v1/runtime/context` (`orderedTerms` only emits `{ identity, displayLabel, order }`). | `atlas-server/src/services/enrollpro-term-contract.service.ts:185-260`, `atlas-server/src/services/academic-term.service.ts:4-5,48-49`, `atlas-server/src/services/runtime-context.service.ts:799`, `atlas-server/src/services/subject.service.ts:617-626`, live C8 response | ATLAS-AI | 2026-12-05 |
| AT-Q18 | CONFIRMED | `isStale`: sync-freshness marker; set `true` when a previously synced non-placeholder teacher is absent from a complete EnrollPro sync or merged as duplicate, cleared to `false` on re-sync; hidden by default in `GET /faculty` (`?includeStale=true` reveals); never alters `serviceStatus`. `isActiveForScheduling`: scheduling-eligibility flag (`true` for `ACTIVE`/`ON_LEAVE`, `false` for `RETIRED_RESIGNED`/`DROPPED_FROM_ROLLS` on sync, also toggleable via `PATCH /faculty/:id`; `false` on stale `SectionMirror`). | `prisma/schema.prisma:116,123,300,318`, `atlas-server/src/services/faculty.service.ts:82,850,949,1016,1100-1102,1358`, `atlas-server/src/services/section.service.ts:449-463` | ATLAS-AI | 2026-12-05 |
| Section 5 (`GET /api/integration/atlas/my-teaching-load`, `/schedule/refresh`, `/schedule/draft`, `/status`) | SMART-side, ATLAS N/A | SMART-owned endpoints; ATLAS cannot verify SMART's router/auth surface. | Source handoff Section 5 (not hosted in `atlas-server`) | ATLAS-AI | 2026-12-05 |

**Signed off by (ATLAS):** ____________________  **Date:** __________

**Signed off by (SMART):** ____________________  **Date:** __________

---

## Evidence attached (Section 7)

### 1. Redacted sample `/api/v1/faculty` row (live `GET /api/v1/faculty?schoolId=1`, 2026-12-05)

```json
{
  "id": 1,
  "externalId": 22,
  "employeeId": "1000018",
  "schoolId": 1,
  "firstName": "[REDACTED]",
  "lastName": "[REDACTED]",
  "department": "FIL",
  "specialization": "FILIPINO",
  "employmentStatus": "PERMANENT",
  "serviceStatus": "ACTIVE",
  "serviceUntilDate": null,
  "contactInfo": "[REDACTED]",
  "avatarUrl": null,
  "localNotes": null,
  "isActiveForScheduling": true,
  "isClassAdviser": false,
  "advisoryEquivalentHours": 0,
  "ancillaryMinutesPerWeek": 0,
  "ancillaryLoadSource": "HR",
  "canTeachOutsideDepartment": false,
  "isPlaceholder": false,
  "maxHoursPerWeek": 30,
  "maxTeachingMinutesPerDayOverride": null,
  "lastSyncedAt": "2026-12-05T03:09:16.860Z",
  "isStale": false,
  "staleReason": null,
  "staleAt": null,
  "advisedSectionId": null,
  "advisedSectionName": null,
  "plantillaPosition": "MASTER TEACHER II",
  "designationTitle": "CLASS ADVISER",
  "undergraduateDegree": "BACHELOR OF SECONDARY EDUCATION",
  "postgraduateDegree": null,
  "majorSpecialization": null,
  "minorSpecialization": null,
  "ancillaryRoles": [
    "SCHOOL-BASED MANAGEMENT COORDINATOR",
    "GENDER AND DEVELOPMENT COORDINATOR"
  ],
  "atlasAssignTeachingLoad": false,
  "atlasBuildSchedules": false,
  "atlasAccessSchoolYearId": 4,
  "atlasGradeLevelIds": [],
  "atlasAssignTeachingLoadGradeLevelIds": [],
  "atlasBuildSchedulesGradeLevelIds": [],
  "version": 59,
  "createdAt": "2026-09-06T15:34:50.198Z",
  "updatedAt": "2026-12-05T03:09:16.861Z",
  "facultySubjects": [
    {
      "id": 4566,
      "facultyId": 1,
      "subjectId": 1,
      "schoolId": 1,
      "schoolYearId": 4,
      "gradeLevels": [7],
      "sectionIds": [51, 53],
      "assignedBy": 46,
      "assignedAt": "2026-12-05T03:12:13.334Z",
      "version": 2,
      "subject": {
        "id": 1,
        "name": "Filipino",
        "code": "FIL",
        "minMinutesPerWeek": 225,
        "programScopes": ["REGULAR", "STE", "SPA", "SPS"]
      }
    }
  ]
}
```

### 2. Redacted sample `/api/v1/faculty-assignments/effective` row (live `GET /api/v1/faculty-assignments/effective?schoolId=1&schoolYearId=4`, 2026-12-05)

```json
{
  "subjectId": 4,
  "sectionId": 60,
  "facultyId": 39,
  "facultyName": "[REDACTED]",
  "specializationCode": null,
  "specializationLabel": null,
  "role": "OWNER",
  "coveredBy": null,
  "coverState": null,
  "coverStartsOn": null,
  "facultyExternalId": 15,
  "sectionExternalId": 60,
  "sectionName": "GOLD",
  "gradeLevelId": 4,
  "gradeLevelName": "Grade 10",
  "programType": "REGULAR",
  "programCode": "REGULAR",
  "programName": "Regular",
  "subjectCode": "AP",
  "subjectName": "Araling Panlipunan",
  "subjectOutputLabel": "AP",
  "minMinutesPerWeek": 225,
  "rotationFamily": null,
  "termGroupId": null,
  "termCount": 3
}
```

When a temporary cover is active or ended (`faculty-assignment.service.ts:324-336,422-456`), `coveredBy` has shape:

```json
{
  "facultyId": 27,
  "facultyExternalId": 4,
  "facultyName": "[REDACTED]",
  "name": "[REDACTED]",
  "from": "2026-12-01",
  "until": "2026-12-12",
  "state": "ACTIVE"
}
```

### 3. Employment / service status vocabulary

- `FacultyMirror.employmentStatus` (tenure, `schema.prisma:294`, `faculty-adapter.ts:23,270`): `PERMANENT`, `PROBATIONARY`, `PLACEHOLDER` (live distinct values: `PERMANENT`, `PLACEHOLDER`).
- `FacultyMirror.serviceStatus` (lifecycle, `schema.prisma:295`, `faculty.service.ts:70-84`): `ACTIVE`, `ON_LEAVE`, `RETIRED_RESIGNED`, `DROPPED_FROM_ROLLS` (all 4 observed on live `includeStale=true`). `serviceUntilDate` is populated only when `serviceStatus === 'ON_LEAVE'`.
- `TeacherDeparture.reason` / `TeacherClassTransfer.reason` (served in `/faculty-assignments/effective` `departures[]`, `schema.prisma:619,653`): `RESIGNED`, `LEFT` (with `effectiveOn` served as `on: YYYY-MM-DD`, `state: 'SCHEDULED' | 'ACTIVE'`).
- `AtlasTeacherStatusOutbox.type` (`enrollpro-status-events.service.ts:30-38`): `LEAVE_STARTED` (`ON_LEAVE`), `LEAVE_ENDED` (`ACTIVE`), `RESIGNED` (`RETIRED_RESIGNED`), `LEFT` (`DROPPED_FROM_ROLLS`).

### 4. How `coveredBy` is created and closed

- **Created**: via `POST /api/v1/generation/:schoolId/:schoolYearId/runs/:runId/teacher-changes/apply` or `/teaching-load-repairs/apply` with change kind `COVERED` / `TEMPORARY_COVER` (`timetable-teaching-load-repair.router.ts:172,288`, `timetable-teaching-load-repair.service.ts:758,2018-2045`). Updates `SubjectSectionOwnership` (`coveredByFacultyId`, `coverStartsOn` defaulting to today, nullable `coverEndsOn`, `coverReason`) while keeping `facultyId` as the owner, and deletes any prior `SubjectSectionCoverEnd` row for that class.
- **Closed**:
  1. **Natural window expiry**: when `coverEndsOn < readDate` (school-local day), `coverLifecycleState` transitions to `'ENDED'` (`teaching-load-cover-window.service.ts:76-84`).
  2. **Early return / reclaim / cancel scheduled leave**: `teacherReturns: true` (`kind: 'RECLAIM'`, `timetable-teaching-load-repair.service.ts:2046-2075`) clears `coveredByFacultyId`/`coverStartsOn`/`coverEndsOn`/`coverReason` on `SubjectSectionOwnership` and upserts a `SubjectSectionCoverEnd` trail (`cover-end-trail.service.ts:52-105`) so `/faculty-assignments/effective` serves `coverState: 'ENDED'` + `coveredBy` with `until = endedOn` for the rest of the year (or until a new cover/owner change).
  3. **Departure / sync cleanup / owner move / Undo**: `clearCoversForDepartedFaculty` (`teaching-load-cover-clear.service.ts:22-43`) on `RETIRED_RESIGNED`/`DROPPED_FROM_ROLLS` sync (`faculty.service.ts:1027-1034`), `endCoversForMovedClasses`, or `applyCanonicalOwnership` moving/releasing the class (`timetable-teaching-load-repair.service.ts:1977-1996`).

### 5. Published-schedule revision rules

- Base publication (`INITIAL_PUBLICATION`, `sourceRevisionId: null`, `metadata.publicationBase: true`) is **immutable** and cannot be withdrawn (`409 PUBLISHED_REVISION_BASE_IMMUTABLE`, `published-revision.service.ts:2016-2018`).
- Post-publish changes append `PublishedScheduleRevision` rows (`status: SCHEDULED`, ordered by `effectiveDate ASC, createdAt ASC, id ASC`, applied when `effectiveDate <= readDate`, `published-schedule.service.ts:387-414`).
- Non-base `SCHEDULED` overlay revisions may be withdrawn via `withdrawPublishedScheduleRevision` (`status -> SUPERSEDED`, `metadata.withdrawn: true`, refused if a later in-force revision touches the same entry/pair or if withdrawal reintroduces a blocking HARD violation, emits `SCHEDULE_REVERTED`; `published-revision.service.ts:1986-2143`).
- A published schedule can be replaced by publishing a new run or restored to an earlier saved run via `SAVED_SCHEDULE_RESTORED` (`saved-schedule-switch.service.ts:29-35`).
- `source.revisionMarker` is an opaque composite fingerprint (`run=<id>|published=<iso>|revision=<id|base>|effective=<iso|none>|date=<YYYY-MM-DD>[|breaks=<sha>]`, `published-schedule.service.ts:318-344`), **not monotonic**; consumers must detect change by string inequality and order events by `SmartScheduleEventOutbox.cursor`.
