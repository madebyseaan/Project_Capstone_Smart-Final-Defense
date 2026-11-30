# PLAN — Teacher resignation / departure (2026-12-01)

| Field | Value |
|---|---|
| Status | **Planning.** No code yet. |
| Trigger | Preparing to test a real resignation (teacher with no advisory) |
| Related | `docs/ATLAS-TEACHER-DEPARTURE-AND-ADVISER-2026-12-01.md`, `docs/INCIDENT_REPORT_APPLIED_CHEMISTRY_GRADES_2026-11-26.md` |
| Rule | **No guessing.** Absence from a feed is never proof of resignation. |

---

## 1. What we verified about today's behaviour
Facts only, from code and the live database. These shape the plan; they are not changing.

| Behaviour | Where |
|---|---|
| Departure is **inferred**: a teacher missing from EnrollPro is suspended | `server/src/lib/enrollproSync.ts:343-352`, ratio circuit breaker |
| Assignments are archived by the ATLAS stale-check (`ATLAS_REASSIGNED` with a successor, `ATLAS_STALE_WITH_GRADES` without) | `server/src/lib/atlasSync.ts`, archive block |
| Grades stay attached to the archived assignment | verified on `smart_db` |
| The successor sees inherited grades read-only | `ClassRecordView` + `InheritedGradesNotice` |
| Dashboard labels the event **"transferred"** for every archive reason | `ClassRecordView` / dashboard archived list |
| A temporary cover is now visible (owner + substitute) and attributed | Phase 1A/1B, `lastEditedByUserId`, `ClassCoverPeriod` |
| Advisership is written by both EnrollPro (step 1) and ATLAS (step 2) | `enrollproSync.ts:421-447`, `atlasSync.ts:1094-1116` |
| **ATLAS `/faculty` already returns `employmentStatus`**, plus `isActiveForScheduling` and `isStale` | probed 2026-12-01: 43/43 `PERMANENT`, 43/43 active, 0 stale |

**Consequence:** no data is lost today, but the event is named wrong, timed wrong, and
cannot be distinguished from a temporary feed gap.

---

## 2. The core problem

Four different situations currently collapse into one signal ("the teacher disappeared"):

1. **Resignation** — permanent, effective on a date.
2. **Retirement** — permanent, effective on a date.
3. **Transfer** — the class moves to another teacher, the person stays employed.
4. **Feed gap** — ATLAS or EnrollPro had a bad cycle; the teacher is still employed.

SMART cannot tell them apart, so it must stop guessing.

---

## 3. Decisions

### D1 — Departure is an explicit event, never an inference

Two acceptable sources, in order:

1. **ATLAS `employmentStatus: RESIGNED | RETIRED` with `effectiveDate`** — not available yet
   (their contract only defines `coveredBy` today). Consume it when it exists.
2. **An admin "Record departure" action in SMART** — the deterministic source until then.

A teacher missing from a feed is flagged as **"missing from feed"**, never archived as departed.

### D2 — An effective date is required

- A date (not a timestamp), chosen by the admin.
- Default: today, but the admin must confirm.
- The date is stored on the user and on every affected assignment.

### D3 — Term of departure is derived, not guessed

Using the school year's term dates:

| Effective date falls in | Stored as | Meaning |
|---|---|---|
| T1 range | `T1` | Departed during Term 1 |
| T2 range | `T2` | Departed during Term 2 |
| T3 range | `T3` | Departed during Term 3 |
| Outside all ranges | `BETWEEN_TERMS` | Departed between terms |

If term dates are missing, store `UNKNOWN` and show "effective date" without a term. Never
infer a term from "today".

### D4 — Archive reason is `TEACHER_DEPARTED`

A new reason, distinct from `ATLAS_REASSIGNED` and `ATLAS_STALE_*`. It carries:

- `departureEffectiveAt` (date)
- `departureTerm` (`T1`/`T2`/`T3`/`BETWEEN_TERMS`/`UNKNOWN`)
- `successorTeacherId` when one is assigned

### D5 — A successor is required, or the class is flagged

- Successor assigned → archive with successor, grades inherited by the new assignment.
- No successor → archive as departed **and** create an admin flag `NEEDS_A_TEACHER` on the
  section (visible in Class Assignments and System Health).
- A school year with any `NEEDS_A_TEACHER` section cannot be EOSY-finalized or rolled over.

### D6 — Account timing follows the effective date

- Effective date **today or past** → suspend immediately.
- Effective date **future** → keep access until that date; the scheduler suspends on the day
  (daily check), never earlier.
- Suspension reason: `Resigned effective <date>`.
- Never delete the user; audit rows reference them.

### D7 — Grades are never touched

- Finalized terms stay finalized.
- The current term keeps its grades on the archived assignment; the successor sees them
  read-only and continues from the next term (existing copy-on-edit path).
- No recalculation, no migration of grade rows.

### D8 — Advisory is out of scope for this test

The selected teacher has **no advisory**, so the flow must not require one. If the teacher
does advise a section:

- With a successor → transfer `Section.adviserId` to the successor.
- Without → clear it and flag the section.

This is implemented but **not exercised** by the first test.

### D9 — Everything is audited

One audit entry per step: recorded, archived (per class), suspended, flagged, undone.
Include actor, date, term, successor, and the source (`ADMIN` or `ATLAS`).

---

## 4. Data model

```
User
  departureEffectiveAt  DateTime?
  departureReason       String?      // RESIGNED | RETIRED | OTHER
  departureRecordedBy   String?
  departureRecordedAt   DateTime?

ClassAssignment
  departureEffectiveAt  DateTime?
  departureTerm         String?      // T1 | T2 | T3 | BETWEEN_TERMS | UNKNOWN
  (archivedReason = "TEACHER_DEPARTED")
```

No new table. The audit log already stores history; the user row stores the current state.

---

## 5. Flow — admin records a departure

1. Admin opens **User Management → (teacher) → Record departure**.
2. Enters:
   - effective date (required)
   - reason (`RESIGNED` / `RETIRED` / `OTHER`)
   - successor per active class (dropdown; "no successor" allowed but flagged)
3. SMART shows a **preview** before writing:
   - classes that will be archived
   - term derived from the date
   - successor per class or `NEEDS_A_TEACHER`
   - number of grades that stay in place
4. On confirm (single transaction):
   - set user departure fields
   - archive each active assignment with `TEACHER_DEPARTED` + date + term
   - create successor assignments where chosen
   - suspend the account if the date is today/past
   - write audit entries
5. If the date is in the future, step 4 archives **on that date**, not now. Until then the
   teacher remains active and can finish the term. The scheduler applies it daily.

---

## 6. What each surface shows

### Departing teacher

| Surface | Copy |
|---|---|
| Dashboard | `Departure recorded · effective 15 Jan (Term 2)` — read-only countdown |
| Class records (before the date) | Normal, editable |
| Class records (after the date) | No active classes; archived list shows `Departed · 15 Jan` |

### Successor

| Surface | Copy |
|---|---|
| Class card | Badge `CONTINUING` + `From Term 2 · previously <name>` |
| Class record banner | `You continue this class from Term 2. Earlier terms were recorded by <name>.` |
| Inherited grades | Unchanged: per-term rows labelled `from <name>` |

### Admin / registrar

| Surface | Copy |
|---|---|
| Class Assignments | Reason column shows `Departed` (not `Transferred`) with the date |
| User Management | `Resigned · effective 15 Jan (Term 2)` |
| System Health | `NEEDS_A_TEACHER: <n> sections` when any class has no successor |
| Audit | One line per step, with the actor |

---

## 7. Term rules, stated once

- **Terms before the effective date**: finalized, read-only, untouched.
- **The term containing the effective date**: the departed teacher's entries stay; the
  successor continues from the next term, or from the same term if the admin chooses.
  The admin chooses explicitly; the default is **next term**.
- **Terms after**: the successor owns them from the start.
- The UI always names the term, never "recently".

---

## 8. Edge cases

| Case | Behaviour |
|---|---|
| Effective date in the future | Nothing archived until the date; account stays active; admin can cancel |
| No successor | Class archived, section flagged `NEEDS_A_TEACHER`; EOSY/rollover blocked |
| Teacher rehired before the date | Cancel the departure; no archive |
| Teacher rehired after the date | Reactivate via roster; clear departure fields; assignments are **not** auto-restored (admin reassigns) |
| Teacher had an advisory | Transfer to successor, or clear + flag (not exercised in the first test) |
| Term dates missing | `departureTerm = UNKNOWN`; UI shows only the date |
| Departure on a term boundary | Belongs to the term whose range contains the date; `BETWEEN_TERMS` if none |
| A cover is active when the departure is recorded | Close the cover period; the departure supersedes the cover |

---

## 9. Gates

Run in order; stop on the first red.

- **G0** baseline: `pnpm run verify` on `smart_test_db`, `smart_db` snapshot with the server
  stopped.
- **G1** schema on `smart_test_db` only; `migrate diff` empty; `smart_db` not migrated.
- **G2** API: preview is read-only; confirm is transactional; idempotent per teacher.
- **G3** date logic: term derivation for T1/T2/T3/between/unknown; future date does not
  archive; scheduler applies on the day.
- **G4** grades: count unchanged; finalized terms stay finalized; no recompute.
- **G5** UI + Playwright: departure modal, preview, successor card, admin reason column,
  `NEEDS_A_TEACHER` flag, dark mode, 1366×900 and 375×667.
- **G6** anti-regression: full verify ≥ baseline, 0 lint errors, `smart_db` counts identical,
  PM2 logs clean, banned-pattern scan.
- **G7** report + screenshots + rollback tested.

---

## 10. Tests

| Layer | Cases |
|---|---|
| Unit | term derivation; date-vs-today decision |
| Integration (test DB) | record departure archives with `TEACHER_DEPARTED`, links successor, grades untouched; future date no-op until the date; no-successor flag; rehire cancels |
| API | preview does not write; confirm writes once; second confirm is idempotent |
| UI | wording per role; reason column; flag |
| Manual | full walkthrough with screenshots |

---

## 11. Rollback

- Revert the commits; the schema is additive (nullable columns, one new reason string).
- A recorded departure can be undone from the UI **before** the effective date.
- After the date, undo means: restore the user, reassign classes manually. Grades are
  untouched either way, so no restore is needed.

---

## 12. Open questions for ATLAS

**Verified 2026-12-01:** `GET /api/v1/faculty?schoolId=1` already returns
`employmentStatus` on every record (43/43 are `"PERMANENT"` today), along with
`isActiveForScheduling` and `isStale`. So ATLAS is the natural source; the missing piece is
the **domain of values and their semantics**, not the field.

1. What values can `employmentStatus` take? Is `RESIGNED` / `RETIRED` / `SEPARATED` one of
   them, and does the record stay in `/faculty` after resignation or disappear?
2. Does `isActiveForScheduling` flip to `false` on resignation, and is that the reliable
   signal?
3. Is there an `effectiveDate` for the status change, or only the record's `updatedAt`?

Until (1) and (3) are answered, **SMART must not map any `employmentStatus` value to a
departure**. The admin action in D1 is the deterministic source; the ATLAS adapter is added
only after a real value is observed and documented. No guessing.

---

## 13. Definition of done

- A teacher can be recorded as departed with a date, reason, and per-class successor.
- Classes archive with `TEACHER_DEPARTED`, the term is named, grades are untouched.
- The successor sees a `CONTINUING` badge and a term-aware banner.
- Admin sees `Departed`, not `Transferred`.
- No successor → flagged, and EOSY/rollover blocked.
- Account suspension happens on the effective date, not on the sync that noticed it.
- Full gate run green; screenshots delivered; rollback tested.
- Advisory logic exists but is not exercised by this test (teacher has none).
