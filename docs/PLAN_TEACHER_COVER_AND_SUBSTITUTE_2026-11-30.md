# PLAN — Teacher cover and substitute visibility (2026-11-30)

| Field | Value |
|---|---|
| Status | **Planning only.** No code written yet. |
| Trigger | ATLAS `smart-teacher-returns-2026-11-29.md` + sandbox simulation |
| Related | `docs/ATLAS-TEACHER-RETURNS-REPLY-2026-11-30.md`, `docs/INCIDENT_REPORT_APPLIED_CHEMISTRY_GRADES_2026-11-26.md` |
| Evidence | `…/rollover-rehearsal-2026-11-29/sim/` (4 screenshots), `server/scripts/simulate-teacher-handoff.ts` |
| Risk class | Schema + sync + teacher UI. **Not** grading math. |
| Ship rule | Branch only until every gate below is green. Never merge on a rollover day. |

---

## 1. The problem, in one page

ATLAS has two different events. SMART implements one.

| ATLAS event | Meaning | Ownership | SMART today |
|---|---|---|---|
| **Cover** — `coveredBy = { … }` | Teacher on leave; someone covers temporarily | Stays with the owner | **Ignored.** Field is not read, not stored, not shown |
| **Reassignment** — `ATLAS_REASSIGNED` | Teacher left; class handed over | Moves to the successor | Old row archived, successor row created, "inherited from" banner |

Consequence, proven on `smart_test_db` on 2026-11-30:

- Maria (substitute) opened Class Records and saw the class as if it were hers.
- Her class record said **"Grade history inherited from Roberto Alcantara"** — handover wording.
- Roberto saw **"No Active Classes"** — no explanation.
- A temporary cover and a permanent departure are **indistinguishable** to both users.

The word *inherited* is the defect. It asserts a permanent transfer that may not have happened.

---

## 2. Scope

### In scope — Phase 1A (ships now)

1. Parse and store `coveredBy` from the ATLAS effective feed, with a tolerant adapter.
2. Show cover state to the **owner** (badge/banner: on leave, who covers, until when).
3. Show cover state in the **admin** class-assignment view.
4. Never let a cover change grades, archives, or locks.
5. Distinguish wording: **“Covering for”** (temporary) vs **“Inherited / reassigned”** (permanent).

### In scope — Phase 1B (only if the feed shows it)

6. Show cover state to the **substitute**, but only if ATLAS emits a row for them
   (`role: "COVER"` or equivalent). Not assumed. If it never appears, this stays
   unimplemented and is documented as such.

### Out of scope (Phase 2 — deliberately deferred)

- Letting the substitute **write** grades or attendance.
- Copy-on-write for a cover (today it is copy-on-write only for reassignment).
- Cover-aware grade-lock exceptions.
- Published-schedule `faculty.coveredBy` (ATLAS has not shipped it).

Phase 2 is a permissions change, not a UI change. Do not start it from this plan.

---

## 3. What we know about the payload (measured 2026-11-30)

Probe: `server/scripts/probe-atlas-cover.ts` (read-only, no database writes).
Source: `GET /faculty-assignments/effective?schoolId=1&schoolYearId=1`.

- 128 assignments, source version `8000000`.
- `coveredBy` is present on **every** assignment; currently `null` on all 128.
- `role` is present on every assignment; currently `"OWNER"` on all 128.
- SMART's Zod schema strips both fields today (`atlasEffectiveAssignmentSchema`).

Observed assignment keys:

```
coveredBy, facultyExternalId, facultyId, facultyName, gradeLevelId,
gradeLevelName, minMinutesPerWeek, programCode, programName, programType,
role, rotationFamily, sectionExternalId, sectionId, sectionName,
specializationCode, specializationLabel, subjectCode, subjectId,
subjectName, subjectOutputLabel, termCount, termGroupId
```

### 3.1 Remaining unknowns

| # | Unknown | Decision taken |
|---|---|---|
| Q1 | Non-null shape of `coveredBy` | Tolerant adapter (below). Unknown shape → store nothing, log the raw keys once |
| Q2 | Whether a cover emits a `role: "COVER"` row | Not assumed. Phase 1B ships only if observed; otherwise documented as unavailable |
| Q3 | Published-schedule `faculty.coveredBy` | Not read. Effective feed only |

No silent guessing: an unrecognised object must surface in the log, not in the UI.

### 3.2 Adapter contract

`parseCoveredBy(raw)` accepts an object and resolves, in order:

| Concept | Accepted keys |
|---|---|
| teacher id | `facultyId`, `teacherId`, `id` |
| teacher name | `facultyName`, `teacherName`, `name` |
| start | `from`, `startDate`, `start` |
| end | `until`, `endDate`, `end` |

Rules:

- `null` / `undefined` → no cover (clear stored values).
- Object with no resolvable teacher id → `null`, plus a one-time
  `[AtlasCover] unrecognised coveredBy keys: …` log.
- Never throw. Never resolve a teacher by name alone.
- Dates parsed as ISO; unparseable → `null` (the badge then renders
  “until further notice”).
- Extra keys are ignored, not rejected.

---

## 4. Data model

Preferred: **new nullable columns on `ClassAssignment`** (one live cover per class).

```
coverTeacherId   String?    -- FK Teacher, null = no cover
coverFrom        DateTime?
coverUntil       DateTime?
coverSource      String?    -- "ATLAS" | "MANUAL"
coverSyncedAt    DateTime?
```

Why not a `ClassCover` history table: covers are transient, the contract has no history requirement, and one row keeps the sync idempotent. Revisit only if ATLAS asks for history.

Rules:

- A cover **never** sets `isActive = false`. Ownership does not move.
- When `coveredBy` returns to `null`, clear all five columns in the same update.
- Reassignment (`ATLAS_REASSIGNED`) keeps its current behaviour and never writes cover columns.

---

## 5. Sync behaviour

- Read `coveredBy` **only** from the effective feed.
- Isolate parsing in one adapter: `server/src/lib/atlasCover.ts`
  - `parseCoveredBy(raw: unknown): CoverInput | null`
  - Tolerates unknown keys, missing dates, and `null`.
  - No throw on a malformed object: log once, keep the previous cover, flag for review.
- Apply inside the existing teaching-load transaction, per assignment.
- Also carry `role` through the parsed assignment (pass-through only). Phase 1A never acts on it.
- Idempotent: same payload → no `updatedAt` churn on `ClassAssignment` (compare before write).
- Log line, once per sync: `[AtlasCover] covers=3 cleared=1`.
- If `coveredBy` is a non-null object the adapter cannot resolve: store nothing, keep any
  previous cover, and log the raw keys **once** (`[AtlasCover] unrecognised coveredBy keys: …`).
- Never archive, never touch `Grade`, never touch locks.

---

## 6. UI contract (no drift)

Design tokens only. No raw palette classes, no inline colors, no `font-black`.

| Surface | Condition | Content | Component |
|---|---|---|---|
| Teacher → Class Records | Owner is covered | Badge `ON LEAVE` + line `Covered by Maria Santos · until 15 Dec` | existing card badge row |
| Teacher → Class Record header | Owner is covered | Banner: `You are on leave. Maria Santos is covering this class until 15 Dec.` | `InheritedGradesNotice` sibling |
| Teacher → Class Records | Viewer is the cover teacher (Phase 1B, only if Q2 observed) | Badge `COVERING` + `Covering for Roberto Alcantara · until 15 Dec` | existing card badge row |
| Teacher → Class Record header | Viewer is cover teacher (Phase 1B) | Banner: `You are covering this class. Grades belong to Roberto Alcantara.` | same |
| Admin → Class Assignments | Any cover | New column `Cover` with teacher + until | `DataTable` column |
| Any inherited banner | Reassignment | Keep `Inherited from … (reassigned)` wording | `InheritedGradesNotice` |

Copy rules:

- Cover = **"Covering for"**, never "Inherited".
- Reassignment = **"Inherited from"**, never "Covering".
- Never show a cover badge with no end date; render `until further notice` instead.
- Empty states unchanged.

Accessibility: badge text is real text (not color-only); banner is `role="status"`; contrast ≥ 4.5:1 in light and dark.

---

## 7. Gates

Each gate must be green before the next starts. Any red = stop and report.

### G0 — Preflight (nothing else runs)

- `git status` clean; branch `feat/teacher-cover-visibility`.
- `pnpm run verify` on `smart_test_db` → baseline count recorded.
- `smart_db` snapshot: 17 tables, counts + `max(updatedAt)` with the server stopped.
- PM2 `server`/`client` online, `/api/health` 200.
- **Fail → stop.**

### G1 — Payload facts recorded (satisfied 2026-11-30)

- Probe output archived under the evidence directory.
- `parseCoveredBy` accepts the aliases in §3.2 and is unit-tested against:
  `null`, `{}`, `{ facultyId, facultyName, from, until }`, alias variants, and
  an object with no resolvable teacher.
- **No non-null shape is invented in the sync path.** Test fixtures using a guessed
  shape must be labelled `ASSUMED` in the test name.
- Adapter never throws; unknown shape logs once and stores nothing.
- **Fail if the adapter throws, or if an unrecognised object reaches the UI.**

### G2 — Schema, sandbox only

- Migration written; applied to `smart_test_db` only.
- `prisma migrate diff` from schema → test DB = empty.
- **`smart_db` must not be migrated in this phase.**
- **Fail → stop.**

### G3 — Sync, sandbox only

- Unit tests: `coveredBy` present, absent, null, malformed, changed dates, cleared.
- Idempotency: two identical syncs → zero `ClassAssignment.updatedAt` changes.
- Cover never archives; never deletes grades; never writes `Grade`.
- Log line present once per sync.

### G4 — API, sandbox only

- Class-record and class-list payloads carry `cover` (teacher name, from, until) additively.
- Existing fields unchanged; legacy rows serialize exactly as today.
- Substitute payload behaves per Q2.

### G5 — UI + Playwright (sandbox stack, ports 5004/5174)

Log in as owner, substitute, and admin. Capture before/after for:

| Page | Check |
|---|---|
| `/teacher/classes` (owner) | `ON LEAVE` badge, correct name + date |
| `/teacher/classes` (substitute) | `COVERING` badge, correct owner name |
| `/teacher/records/:id` (both) | Banner wording matches role; inherited banner unchanged for reassignment |
| `/admin/class-assignments` | Cover column renders |
| dark mode | Badge and banner readable; no white-on-white |
| 1366×900 + 375×667 | no horizontal scroll (`scrollWidth === clientWidth`), no overlap, tap targets ≥ 44px |
| console | 0 errors on every page |

Every page must show **no other visual change** versus the G0 screenshots.

### G6 — Anti-regression

- `pnpm run verify` → tests ≥ baseline, 0 lint errors.
- `smart_db`: counts identical to G0. Any drift = fail.
- PM2 restart, then scan logs for new error-level entries (pre-existing warnings excluded).
- Banned-pattern scan on touched files (raw palette, inline color, `font-black`, `space-y-8`).
- Bundle check: no new dependency.
- **Fail → stop.**

### G7 — Report + screenshots

- Commits listed, files changed, tests added, gate results.
- Screenshot set (owner, substitute, admin, dark, mobile) delivered to the user.
- Rollback steps written and tested on the branch.
- Explicit statement: `smart_db` untouched, or what changed and why.

---

## 8. Test plan

| Layer | Tests |
|---|---|
| Unit | `parseCoveredBy` — full, partial, null, wrong types, extra keys |
| Unit | cover state transition: set → extend → clear |
| Integration (test DB) | sync applies cover; reassignment unaffected; idempotent |
| Integration (test DB) | class-record payload includes cover additively |
| Regression | archived grades still preserved (existing `grade-safety` suite) |
| Playwright | the six page checks in G5 |
| Manual | owner/substitute/admin walkthrough with screenshots |

---

## 9. Rollback

1. `git revert <commits>`; deploy.
2. Columns are nullable and additive — leaving them in place is safe.
3. If a migration must be undone: drop the five columns (no data loss; covers are derived state).
4. Re-run `pnpm run verify`.

No grade, lock, or archive data is touched by this feature, so rollback never needs a restore.

---

## 10. Risks

| Risk | Mitigation |
|---|---|
| Wrong `coveredBy` shape | Adapter isolation + tolerant parse + single fixture |
| Sync writes on every cycle | Compare-before-write; idempotency test |
| Cover mistaken for reassignment in UI | Separate copy strings, separate components |
| Migration applied to live DB mid-rollover | G2 forbids it; merge only after rollover |
| Substitute given write access by accident | Phase 1 is read-only; no route changes for grade writes |
| UI drift | G5 before/after diff; tokens only; banned-pattern scan |

---

## 11. Definition of done

- All gates green on the branch.
- Owner sees “on leave”; admin sees the cover.
- Substitute sees “covering” **only if** ATLAS emits a cover row (Phase 1B); otherwise
  the limitation is documented and the owner/admin views still ship.
- A reassignment still says “inherited”.
- `smart_db` counts unchanged through G6.
- Screenshots delivered.
- Phase 2 explicitly not started.

---

## 12. What this plan will not fix

- Whether EnrollPro should receive cover metadata (separate contract).
- Whether the cover teacher may enter grades (Phase 2).
- The incident-report follow-ups (items 1, 3, 4, 5, 7) — separate track.

---

## 13. Autonomous execution brief

Paste this section to the workhorse. It is self-contained: run it top to bottom and
stop only on a red gate.

```text
Read AGENTS.md, then this plan (§1–§14). Execute §13 autonomously; do not ask
questions. Stop only on a red gate or a hard-rule violation.

CONTEXT
- HEAD 8a49722 (plan). Server baseline: 851 passed / 77 skipped, 0 lint errors.
- smart_db: 2023-2024 ACTIVE, 3,030 grades, 91 enrollments, 24 sections.
- ATLAS effective feed already sends `coveredBy` (null on all 128) and
  `role: "OWNER"` (all 128). SMART's Zod strips both. No ATLAS dev available.
- Do not wait for a sample payload.

HARD RULES
- smart_db: SELECT only. No writes, no migrations, no db push, no migrate deploy.
- All writes go to smart_test_db. URL file:
  C:\Users\Sean\AppData\Local\Temp\opencode\hardcoded-fixes-2026-11-29\test-db-url.txt
  (read it; never print it).
- Branch feat/teacher-cover-visibility. No merge to main.
- Do not touch server/scripts/tmp-*.ts.
- No Phase 2 (no grade/attendance writes for cover teachers).
- No grading math, weight, lock, or archive changes. No new dependency.
- Files < 1000 lines. UI tokens only (no raw palette, inline colors, font-black,
  space-y-8 on page roots).

TASKS — commit separately
T1 Adapter + schema (test DB only)
   - server/src/lib/atlasCover.ts: parseCoveredBy per §3.2 (aliases, null, no-throw,
     no resolve by name, one-time log of unrecognised keys).
   - Five nullable ClassAssignment columns per §4; migration; apply to test DB only.
T2 Sync
   - Read coveredBy from the effective feed; keep `role` pass-through.
   - Compare-before-write (identical payload → no updatedAt change).
   - Unresolvable object → store nothing, keep previous cover, log once.
   - Log once per sync: [AtlasCover] covers=N cleared=M.
   - Cover never archives, never touches Grade, never touches locks.
T3 API (additive)
   - Class list + class record gain `cover: { teacherName, from, until } | null`.
   - Legacy rows byte-identical; assert no key removal.
T4 UI Phase 1A
   - Owner badge: ON LEAVE + "Covered by <name> · until <date>".
   - Owner banner: "You are on leave. <name> is covering this class until <date>."
   - Admin → Class Assignments: Cover column.
   - No end date → "until further notice".
   - Reassignment keeps "Inherited from …"; never mix wording.
T5 UI Phase 1B (conditional)
   - Build only if a `role: "COVER"` row is actually observed.
   - Otherwise write one paragraph in the plan log saying it stays unimplemented.
T6 Sandbox fixture
   - Extend server/scripts/simulate-teacher-handoff.ts with a cover variant that
     sets the five columns directly (no ATLAS needed), keeping the reassignment
     scenario intact.

GATES — stop at the first red one
G0 clean branch; verify on test DB == 851/77/0; smart_db snapshot with server stopped.
G1 adapter unit tests: null, {}, full object, aliases, no-id object, bad dates.
   Adapter must never throw.
G2 migration on test DB only; migrate diff → empty; smart_db untouched.
G3 sync tests + idempotency + cover-never-archives.
G4 API additive tests.
G5 Playwright on the sandbox stack:
     server 5004: DATABASE_URL=smart_test_db,
       ENROLLPRO_URL=http://127.0.0.1:9/api, ATLAS_URL=http://127.0.0.1:9/api,
       ALLOW_LOCAL_TEACHER_FALLBACK=true, SYNC_INTERVAL_MINUTES=600
     client 5174: VITE_PORT=5174, VITE_PROXY_TARGET=http://localhost:5004
   Pages: /teacher/classes (owner), /teacher/records/:id (owner),
   /admin/class-assignments. Dark mode, 1366x900 and 375x667.
   Pass: 0 console errors, scrollWidth === clientWidth, no overlap,
   tap targets >= 44px, untouched areas unchanged.
   Capture before (main) and after (branch) per page.
G6 full verify >= 851 passed, 0 lint errors; smart_db counts identical to G0;
   pm2 restart + log scan for new errors; banned-pattern scan; no new dependency.
G7 write REPORT.md (format in §14) and hand the screenshot block to the user.

EVIDENCE
C:\Users\Sean\AppData\Local\Temp\opencode\cover-ui-2026-11-30\

STOP RULES
- Any red gate → stop, write the failure into REPORT.md, end the run.
- Temptation to write to smart_db → stop instead.
- Adapter cannot be made total (it throws somewhere) → stop at G1.
- 06:00 local with work unfinished → stop and report partial.
```

---

## 14. Report format

`REPORT.md` must end with the block below, filled in with absolute paths, so it can be
pasted into chat and the screenshots render.

```markdown
## Cover UI — result

Branch: feat/teacher-cover-visibility · HEAD <sha>

| Gate | Result |
|---|---|
| G0 baseline | <pass/fail> |
| G1 adapter | <pass/fail> |
| G2 migration | <pass/fail> |
| G3 sync | <pass/fail> |
| G4 API | <pass/fail> |
| G5 Playwright | <pass/fail> |
| G6 anti-regression | <pass/fail> |

Tests: <n> passed / <n> skipped · lint: 0 errors
smart_db: <counts before> → <counts after>

### Screenshots

![Owner class records](C:/Users/Sean/AppData/Local/Temp/opencode/cover-ui-2026-11-30/after-owner-classes.png)
![Owner class record banner](C:/Users/Sean/AppData/Local/Temp/opencode/cover-ui-2026-11-30/after-owner-record.png)
![Admin cover column](C:/Users/Sean/AppData/Local/Temp/opencode/cover-ui-2026-11-30/after-admin-cover.png)
![Dark mode](C:/Users/Sean/AppData/Local/Temp/opencode/cover-ui-2026-11-30/after-owner-dark.png)
![Mobile 375px](C:/Users/Sean/AppData/Local/Temp/opencode/cover-ui-2026-11-30/after-owner-375.png)

### Not done
- <Phase 1B if unobserved, or "none">
- <anything red or assumed>
```

