# Contract intake review — 2026-12-08 documents

| Field | Value |
|---|---|
| Reviewed | 2026-12-09 |
| Sources | `aims_reply.md`, `ACTIVE-TERM-INTEGRATION.md`, `SMART-NOT-RETURNING-LEARNER-FEED.md`, `ATLAS-SMART-PERSONNEL-ON-LEAVE-FIELDS.md` (this folder) |
| Method | Read-only GETs against dev EnrollPro + read-only DB query + code read |
| Rule | Every row cites `file:line`, a live payload, or a DB count. No guesses. |

## Live evidence (2026-12-09)

| Probe | Result |
|---|---|
| `GET /api/integration/v1/active-term` | `schoolYearId=5`, `2026-2027`, `TRIMESTER`, `termState=ACTIVE`, `currentDate=2026-06-10`, `currentDateTime=2026-06-10T07:37:09.013Z`, `timeSource=MOCKED`, `activeTerm=T1`, `upcomingTerm=T2` (starts 2026-09-16) |
| `GET /integration/v1/learners?schoolYearId=5` | 3 rows: 2 `OFFICIALLY_ENROLLED`; 1 `TRANSFERRED_OUT` with `section=null`, `gradeLevel=Grade 8`, `enrolledAt=null`, `applicationStatus=TRANSFERRING_OUT`, `eosyStatus=TRANSFERRED_OUT`, `learnerStatus=TRANSFERRED_OUT` |
| `GET /integration/v1/faculty?includeInactive=true` | 47 rows: 44 `ACTIVE`, 2 `RETIRED_RESIGNED`, 1 `ON_LEAVE`; `serviceUntilDate` 0 rows, `serviceRemarks` 13 rows, `serviceEvidencePaths` 0 rows, `serviceEffectiveDate` 15 rows |
| Second faculty probe | `502 Bad Gateway` — EnrollPro is intermittently unavailable; SMART falls back to DB |
| DB `smart_db` | SY `2026-2027` ACTIVE, 12 sections, 2 enrollments (both `ENROLLED`), no blank-name section; `settings.currentTerm=T1`, `atlasEmptyLoadSeenAt=null` |

Consequence: the Not-Returning learner exists upstream but **has no SMART row yet**. The next learner sync reaches [enrollproSync.ts:887](../..//server/src/lib/enrollproSync.ts) with `sectionName=''` and `gradeLevel='Grade 8'`, so it will either create a Section named `""` or, if the grade level were missing, skip the learner.

## 1. `aims_reply.md` — ATLAS EMPTY state

| Contract rule | Code today | Status |
|---|---|---|
| `assignments[]` is authoritative; `state` is a summary | `resolveEffectiveLoadState` treats a populated list as POPULATED and logs/audits the contradiction (`atlasSync.ts:758-800`) | **DONE** (commit `f2f1739`) |
| Never archive on a single transition | Two-observation guard: first EMPTY defers, second after ≥20 min archives (`atlasSync.ts:1329-1364`) | **PARTIAL** |
| Key the guard on `(state, assignments.length, version)` | Only `atlasEmptyLoadSeenAt` is stored; `version` and the assignment count are not recorded (`schema.prisma` `SystemSettings`) | **GAP** |
| Preserve when the year was never POPULATED | First EMPTY defers, but the second confirms and archives; at rollover the set is empty so the archive is a no-op | **LOW RISK** |
| `/schedules/published` requires an explicit `termIndex` | Always sent (`atlasScheduleSync.ts:87`) | **OK** |
| Relay to AIMS: its mirror still branches on `source.state === 'EMPTY'` | AIMS-side (`class-sync.service.ts`), not SMART code | **OUT OF SCOPE — relay** |

Fix: store the last `(state, version, assignments.length)` observation and require the same tuple twice, at least 60 s apart, before archiving.

## 2. `ACTIVE-TERM-INTEGRATION.md` — term state (largest gap)

| Requirement | Code today | Status |
|---|---|---|
| Consume `termState` / `currentDate` / `currentDateTime` / `timeSource` | No occurrence in `server/src` except comments in `index.ts:401-405`; client type returns only `activeTerm` + `schoolYearId` (`enrollproClient.ts:776-780`) | **GAP** |
| Never synthesize `T1` | `resolveCurrentTerm` returns `settings.currentTerm ?? 'T1'` when EnrollPro is unreachable **or** `activeTerm` is null (`grades-sub/helpers.ts:89-93`) | **GAP** |
| Block term-scoped writes while no term is active | No null path exists; grade save/clear/AIMS import compare against the fallback term (`grades-sub/classes.ts:561-574`, `:818-831`, `:1234-1247`) | **GAP** |
| No local term identities/state | T1–T3 enum plus `SystemSettings.currentTerm`; registrar reads `settings.currentTerm ?? "T1"` directly (`registrar/main.ts:359`, `termFinalization.ts:84`) | **GAP** |
| Do not use the local clock for term logic | Scheduler uses `getEnrollProNow` when reachable, otherwise the local clock (`index.ts:419-439`); grade deadlines use `resolveEffectiveNow` (`helpers.ts:103-106`) | **PARTIAL** |
| Cache key includes the EnrollPro school-year id; ≤5 min | 60 s TTL, no school-year key (`helpers.ts:47-68`) | **GAP** |
| Ordered `terms[]` is the contract | `getIntegrationV1SchoolYear` parses legacy `term1Start..term3End` only (`enrollproClient.ts:626-650`); branding derives thirds from opening/closing when dates are missing (`enrollproBrandingSync.ts:280-299`) | **GAP (dates)** |
| Show "Term not yet active" with the upcoming term | No UI signal; `currentTerm` is always a string | **GAP** |

Required changes, in order:

1. Full `active-term` type: `activeTerm: string | null`, `termState`, `currentDate`, `currentDateTime`, `timeSource`, `upcomingTerm`, `previousTerm`.
2. `resolveTermContext()` returning `{ term, state, timeSource }`; `resolveCurrentTerm` keeps working for reads only. No `T1` fallback on the write path.
3. One `assertTermWritable()` gate used by grade save/clear, AIMS import, attendance writes, term finalize/unfinalize, and EOSY. Returns 423/409 `TERM_NOT_ACTIVE` with the upcoming term dates.
4. Replace the two direct `settings.currentTerm ?? "T1"` reads.
5. Cache key `enrollpro:active-term:<schoolYearId>`.
6. UI banner from `upcomingTerm` instead of rendering T1.

## 3. `SMART-NOT-RETURNING-LEARNER-FEED.md`

| Requirement | Code today | Status |
|---|---|---|
| Accept `TRANSFERRING_OUT` | Keyword classifier maps any `TRANSFER*` (without `_IN`) to `TRANSFERRED` (`enrollproLifecycleStatus.ts:33-43`) | **OK — add a test** |
| Accept `section = null` | `sectionName=''` then a Section upsert on `''`; a missing grade level drops the learner (`enrollproSync.ts:887-913`) | **GAP (live, next sync)** |
| Create a missing learner, then mark terminal | Requires a resolved section before the student is created (`enrollproSync.ts:913`) | **GAP** |
| Never require a section | `Enrollment.sectionId` is required, `@@unique([studentId, sectionId, schoolYear])` (`schema.prisma` Enrollment) | **BLOCKED — decision** |
| Do not use `learnerStatus` alone | Any terminal candidate wins, including a stale `learnerStatus` (`enrollproLifecycleStatus.ts:62-79`) | **GAP (latent)** |
| Idempotent re-send | Upsert keyed by `(student, section, SY)` — stays idempotent only if the storage decision keeps a stable key | **DEPENDS** |
| `meta.total` matches the terminal rows | Untested | **GAP** |

Storage decision (needed before code):

- **A. Nullable `Enrollment.sectionId`** — clean model, but the unique key and every roster/attendance/SF query assume a section. High blast radius.
- **B. Reserved placeholder section per year + grade** (`UNASSIGNED`), hidden from rosters, forms, attendance, and section pickers; terminal learners resolve there. No migration, reversible, and the existing upsert key still works. Recommended.
- **C. Lifecycle-only row (no Enrollment)** — Former Students would need a second source; `isStudentAlumni` reads enrollments (`registrar/main.ts:2346-2382`).

## 4. `ATLAS-SMART-PERSONNEL-ON-LEAVE-FIELDS.md`

| Requirement | Code today | Status |
|---|---|---|
| `ON_LEAVE` keeps login enabled | Not a permanent separation (`enrollproSync.ts:121-130`); rehire predicate accepts `ON_LEAVE` (`:184-186`) | **OK** |
| `TRANSFERRED` is a valid service status | Already in the separation set (`enrollproSync.ts:125`) | **OK** |
| Show leave start/end | `serviceUntilDate` is fetched (`enrollproClient.ts:380`) and then dropped; `Teacher` has no leave columns | **GAP** |
| `serviceRemarks` as the reason | Not copied in the faculty merge (`enrollproClient.ts:376-381`); no `serviceRemarks` on the teacher object | **GAP** |
| List `serviceEvidencePaths` by file name | Absent from the integration type and the merge | **GAP** |
| Exclude from active load | Load is owned by ATLAS `assignments[]`; EP sync does not create assignments | **OK (verify with a test)** |
| Date-only Manila, inclusive | `parseServiceEffectiveDate` uses `new Date('YYYY-MM-DD')` → UTC midnight, i.e. 08:00 Manila (`enrollproSync.ts:189-193`) | **GAP (8-hour shift)** |

## Suggested order

1. **Term state** (gates grading/attendance writes; the contract has no fallback).
2. **Not-Returning storage decision + sectionless sync** (live row waiting; current path writes a blank section).
3. **ON_LEAVE display fields** (additive schema: leave start/end, remarks, evidence paths).
4. **EMPTY version keying** (small hardening).
5. **D1 death reason** (SMART-owned, still open).
