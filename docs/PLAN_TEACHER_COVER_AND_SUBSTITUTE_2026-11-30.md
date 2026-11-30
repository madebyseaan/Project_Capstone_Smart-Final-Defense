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

### In scope (Phase 1 — read-only visibility)

1. Parse and store `coveredBy` from the ATLAS effective feed.
2. Show cover state to the **owner** (badge/banner: on leave, who covers, until when).
3. Show cover state to the **substitute** if ATLAS emits a pair for them.
4. Show cover state in the **admin** class-assignment view.
5. Never let a cover change grades, archives, or locks.
6. Distinguish wording: **"Covering for"** (temporary) vs **"Inherited / reassigned"** (permanent).

### Out of scope (Phase 2 — deliberately deferred)

- Letting the substitute **write** grades or attendance.
- Copy-on-write for a cover (today it is copy-on-write only for reassignment).
- Cover-aware grade-lock exceptions.
- Published-schedule `faculty.coveredBy` (ATLAS has not shipped it).

Phase 2 is a permissions change, not a UI change. Do not start it from this plan.

---

## 3. Blocking unknowns (must be answered before G3)

| # | Question | Why it blocks | Fallback if unanswered |
|---|---|---|---|
| Q1 | Exact shape of `coveredBy` (field names, date format, nullable pairs) | Parser cannot be written blind | Tolerant adapter + fixture guess; one file to fix |
| Q2 | Does the effective feed emit a pair for the **cover teacher**? | Decides whether the substitute sees anything | Build owner+admin only; substitute view stays absent and is documented |
| Q3 | Is a cover ever written to the published schedule? | Affects which feed we read | Read only the effective feed |

Ask once, in writing. Do not guess silently in code.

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
- Idempotent: same payload → no `updatedAt` churn on `ClassAssignment` (compare before write).
- Log line, once per sync: `[AtlasCover] covers=3 cleared=1`.
- Never archive, never touch `Grade`, never touch locks.

---

## 6. UI contract (no drift)

Design tokens only. No raw palette classes, no inline colors, no `font-black`.

| Surface | Condition | Content | Component |
|---|---|---|---|
| Teacher → Class Records | Owner is covered | Badge `ON LEAVE` + line `Covered by Maria Santos · until 15 Dec` | existing card badge row |
| Teacher → Class Record header | Owner is covered | Banner: `You are on leave. Maria Santos is covering this class until 15 Dec.` | `InheritedGradesNotice` sibling |
| Teacher → Class Records | Viewer is the cover teacher (Q2 = yes) | Badge `COVERING` + `Covering for Roberto Alcantara · until 15 Dec` | existing card badge row |
| Teacher → Class Record header | Viewer is cover teacher | Banner: `You are covering this class. Grades belong to Roberto Alcantara.` | same |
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

### G1 — Answers or documented assumptions

- Q1/Q2/Q3 answered, or a written assumption is approved by the user.
- Adapter fixture committed with the assumed shape.
- **Fail → stop.** No blind parser in code.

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
- Owner sees "on leave"; substitute sees "covering"; admin sees the cover.
- A reassignment still says "inherited".
- `smart_db` counts unchanged through G6.
- Screenshots delivered.
- Phase 2 explicitly not started.

---

## 12. What this plan will not fix

- Whether EnrollPro should receive cover metadata (separate contract).
- Whether the cover teacher may enter grades (Phase 2).
- The incident-report follow-ups (items 1, 3, 4, 5, 7) — separate track.
