# ATLAS load history — plan (2026-12-12)

| Field | Value |
|---|---|
| Input | `SMART-NOTE-LOAD-HISTORY-01.md` (ATLAS, 2026-12-09) |
| Scope | FIX-07a retired fidelity; FIX-07b consume the change feed |
| Rule | No guessing. Every design claim below cites a live probe or `file:line`. |
| Freeze | The current `main` is frozen and green. This plan is post-freeze work. |

## 1. What ATLAS gives us

1. `GET /faculty-assignments/assignment-changes` — explicit ownership changes with
   `previousFacultyId` → `facultyId` (null = removed), `reason`, `category`, `changedAt`,
   `batchKey`, `changedByName`.
2. `facultyStatusReason` (`RETIRED`/`RESIGNED`/null) + `facultyStatusLabel` on `/faculty`, and
   `reason: RETIRED` on departures.

## 2. Facts verified (live, 2026-12-12)

### 2.1 Feed mechanics

| Fact | Evidence |
|---|---|
| 20 rows for SY 5, ids **1..20**, `changedAt` 2026-12-09T10:41 → 2026-12-11T06:36 | full walk |
| `since` is **exclusive** and id-based | `since=1` → 2..20; `since=19` → 20; `since=20` → 0 |
| `asc` is the forward order; `nextCursor` null at the end | 1 page of 20 |
| `order=desc` + `since` pages **backward** (`since=10` → 9,8,7) | not for forward polling |
| `order=DESC` (uppercase) → **400**; duplicate `limit` params → 400 | param validation is strict |
| `paging = { cursorField: "id", dedupeBy: "id", holdBackSeconds: 150 }` | response |
| `source.contractVersion = 3` | response |
| Filters work: `facultyId=39` → 3; `subjectId=4&sectionId=73` → 3 | probes |
| All 20 rows are `MANUAL` (19 reassignments, 1 new); 7 teachers, 14 batches | grouping |
| No `facultyId: null` row yet (removal path unexercised) | probe |

### 2.2 Mapping traps (the important part)

| Fact | Evidence |
|---|---|
| `sectionExternalId` is the EnrollPro section id; SMART resolves it via `Section.enrollproSectionId` | row 1 `sectionExternalId=73` → TULIP (`enrollproSectionId=73`) |
| The feed's `sectionId` is **not** the ATLAS schedule section id | row `sectionId=73`; `AtlasCrosswalk` SECTION ids are 3559–3570 |
| ATLAS sends **base** subject codes (`AP`, `FIL`, `SCI_BIO`) | row 1 `subjectCode=AP` |
| SMART class assignments use **grade-suffixed** codes (`AP9`, `FIL8`, `SCI_BIO8`) | DB: TULIP AP9, MAKABANSA FIL8, etc. |
| The SUBJECT crosswalk maps to **base** subjects (`AP`), not the class subject | crosswalk atlasId 4 smartId = base AP |
| Base code + section grade digit resolves every feed row | AP→AP9, FIL→FIL8, SCI_BIO→SCI_BIO8; 20/20 |
| A naive exact-code match silently picks the wrong (base) subject | probe with exact code: 15/15 "missing class" |
| Faculty resolves via `/faculty` `id`→`employeeId`→`Teacher.employeeId`, or `externalId` | 20/20 `to`; 10/20 `from` (rest are new) |

### 2.3 Consistency today

| Fact | Value |
|---|---|
| Unique classes in the feed | 15 |
| Feed's latest teacher == current active assignment | **14** |
| Disagreements | **0** |
| No active assignment | **1** — MABINI / FIL7: feed says `to=15` at 06:36, SMART has two archived rows (`ATLAS_REASSIGNED`) and no active class |

That one case is why the feed must **not** drive ownership in phase 1: the effective load is still
SMART's applied truth, and the feed can disagree.

### 2.4 Retirement today

| Fact | Evidence |
|---|---|
| One live `RETIRED_RESIGNED` row: `serviceReason` null, `facultyStatusReason` null, `facultyStatusLabel` "Retired / Resigned" | `/faculty` |
| SMART maps it to `RESIGNED` | `atlasSync.ts:96-110` |
| A departure `reason: RETIRED` becomes `OTHER` | `atlasDepartures.ts:86-90` |
| Labels have no Retired | `departure.ts:48-56` |
| Admin manual entry has no Retired option | `TeacherDepartures.tsx:163-166` |

## 3. Options (brainstorm)

| Option | What | Pros | Cons | Verdict |
|---|---|---|---|---|
| **A. Audit-only** | Poll the feed, write AuditLog rows/summaries, no table/UI | Smallest; no schema | No queryable history; replay needs a cursor anyway; audit log is action-shaped | Fallback |
| **B. Persisted history + read-only UI** | New change table + cursor + admin/registrar history view; **does not change ownership** | Answers "why did this class change teacher"; replay-safe; discrepancy badges; safe | Schema + UI + tests | **Recommended** |
| C. Feed drives ownership | Use changes to reassign/archive classes | Could fix lag | Double authority; live MABINI/FIL7 disagreement; flapping; grades/AIMS links at risk | **Rejected** for now |
| D. Event/webhook | Push changes | Lower latency | ATLAS offers a poll endpoint only in this note | Not available |

## 4. FIX-07a — retired fidelity (small, safe)

No schema (`User.departureReason` is a string).

1. `DepartureReason` union: add `RETIRED` and `RETIRED_OR_RESIGNED` (labels "Retired" /
   "Retired / Resigned").
2. `mapAtlasServiceSeparation`:
   - `facultyStatusReason === "RETIRED"` → `RETIRED`;
   - `"RESIGNED"` → `RESIGNED`;
   - null + `facultyStatusLabel` "Retired / Resigned" → `RETIRED_OR_RESIGNED`;
   - fall back to today's `serviceReason` mapping only when both are absent.
3. `normalizeDepartureReason` (departures[]): accept `RETIRED`.
4. `reasonLabel`: add the two labels.
5. `TeacherDepartures` manual options: Retired, Retired / Resigned.
6. Tests: mapping matrix (RETIRED, RESIGNED, null+label, unknown, DECEASED precedence), departure
   `reason: RETIRED`, old records unchanged.
7. Gates: full suite + a targeted admin spec; re-freeze.

**Effort:** 1–2 h.

## 5. FIX-07b — consume the change feed (read-only history)

### 5.1 Authority decision

- **Current ownership stays with the effective-load apply.** The feed is **history + explanation +
  discrepancy detection**. No phase-1 assignment writes. This avoids double authority and protects
  grades/AIMS links.
- Optional phase 2 (post-defense): promote a change to an assignment action only when the feed and
  the load agree, with a flag and a kill switch.

### 5.2 Data model (additive)

```prisma
model AtlasAssignmentChange {
  id                 String   @id @default(cuid())
  schoolId           Int
  schoolYearId       Int
  atlasChangeId      Int
  schoolYearLabel    String
  subjectCode        String
  subjectId          String?  // SMART Subject.id after mapping
  sectionExternalId  Int?
  sectionId          String?  // SMART Section.id after mapping
  previousFacultyId  String?  // SMART Teacher.id
  facultyId          String?  // SMART Teacher.id; null = removed
  previousAtlasId    Int?
  facultyAtlasId     Int?
  reason             String
  category           String
  changedAt          DateTime
  changedBy          String?
  changedByName      String?
  batchKey           String?
  resolved           Boolean  @default(false)
  discrepancy        String?  // NO_ACTIVE_CLASS | TEACHER_MISMATCH | ACTIVE_AFTER_REMOVAL | UNRESOLVED_*
  createdAt          DateTime @default(now())

  @@unique([schoolId, schoolYearId, atlasChangeId])
  @@index([schoolYearLabel, changedAt])
  @@index([sectionId])
  @@index([facultyId])
}

model AtlasAssignmentChangeCursor {
  id            String   @id @default(cuid())
  schoolId      Int
  schoolYearId  Int
  cursor        String   @default("0")
  lastChangeAt  DateTime?
  lastPolledAt  DateTime?
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  @@unique([schoolId, schoolYearId])
}
```

Follows the existing `AtlasScheduleFeedCursor` pattern (`schema.prisma:1064`).

### 5.3 Polling

- Hook: after the effective-load apply in `runAtlasSync` (coordinator calls it at
  `syncCoordinator.ts:456`), or a separate `syncAtlasAssignmentChanges()` called right after.
- Start without `since`, then pass the returned `nextCursor`; `limit=200`, `order=asc`.
- Loop bounded (e.g., 20 pages), commit each page, advance the cursor **only after** the page is stored.
- Read `holdBackSeconds` from `paging`; never hard-code 150.
- Dedupe by `atlasChangeId` (unique) via `createMany({ skipDuplicates })` or upsert.
- **Gap detection:** ids are sequential (1..20). If the first row of a page is `> cursor + 1`, log
  `CURSOR_GAP` and do not silently assume completeness. Do not reset the cursor automatically.
- On a school-year switch, reset the cursor to 0 for the new `schoolYearId`; never reuse a cursor
  across years.
- Backfill from `since=0`: 20 rows today; safe.

### 5.4 Mapping (the trap)

Resolve in this order, and store unresolved rows instead of dropping them:

1. **Section**: `sectionExternalId` → `Section.enrollproSectionId` + `schoolYearLabel`.
   If null, try `sectionId` as an EnrollPro id. If still null → `UNRESOLVED_SECTION`. Never match by
   name alone.
2. **Subject**: `subjectCode` + section grade digit (`AP` + `GRADE_9` → `AP9`) → `Subject.code`.
   If not found, try the exact `subjectCode` (for subjects without a grade suffix). If still not
   found, try the SUBJECT crosswalk `smartId` **only if** its code matches the section grade.
   Never use the base subject when a grade-suffixed class exists.
3. **Faculty**: `facultyId` → `/faculty` `id` → `employeeId` → `Teacher.employeeId` (reuse
   `AtlasFacultyIndex.byAtlasId`); fallback `facultyExternalId` → `byExternalId`; never match by name.
   Same for `previousFacultyId`/`previousFacultyExternalId`.
4. Store both the raw ATLAS ids and the resolved SMART ids; `resolved` = section + subject + to-teacher
   all resolved (for a removal, `facultyId` null is expected).

### 5.5 Discrepancy detection (read-only)

For each row, find the active `ClassAssignment` for the resolved section + subject:

| Feed | Current active class | Result |
|---|---|---|
| `facultyId` matches the active teacher | same | `resolved` |
| `facultyId` differs | exists | `TEACHER_MISMATCH` |
| `facultyId` null | exists | `ACTIVE_AFTER_REMOVAL` |
| `facultyId` non-null | none | `NO_ACTIVE_CLASS` (the live MABINI/FIL7 case) |
| mapping failed | — | `UNRESOLVED_*` |

Never change the class from this pass. One AuditLog summary per batch (batchKey) and one warning per
discrepancy, deduped by atlasChangeId.

### 5.6 UI (read-only)

- Admin: a **Teaching Load History** tab in `ClassAssignments` (or a sibling page) with filters:
  school year, section, subject, teacher, reason, category, date; a discrepancy badge and a detail
  dialog (batch, changedBy, raw ids).
- Registrar: the same read-only table filtered to a section (optional phase 1b).
- Teacher: "Why did this class leave my load?" — a read-only card on the class list for archived
  assignments (optional, high empathy).
- No actions; no reassign buttons.

### 5.7 Tests

- Mapping matrix: base+suffix, exact, crosswalk fallback, unresolved section/subject/teacher.
- Cursor: `since` exclusive, page to null, cursor advance only after commit, gap detection,
  year switch resets.
- Idempotency: replay the same page → no duplicates.
- Discrepancy: match, mismatch, removal-active, no-active-class.
- Integration: run against a 3-row fixture; assert **zero** ClassAssignment writes.
- Live dry run: 20 rows → 14 resolved, 1 `NO_ACTIVE_CLASS`, 0 mutations.

### 5.8 Rollout

- Additive migration; env `ATLAS_LOAD_HISTORY_ENABLED` default **off**.
- Backfill from 0 with the flag on in dry-run mode (store only, no audits) → inspect → enable audits/UI.
- Rollback: disable the flag; the tables are inert.

### 5.9 Effort

~1.5–2 days: schema/lib/mapping/tests (~1 day), UI + spec (~0.5 day), dry run + gates (~0.5 day).

## 6. Risks / unknowns

1. **Subject ambiguity** is the main footgun; the plan's base+grade rule is proven on 20/20 rows.
2. **Section ids**: the feed's `sectionId` is the EP id in the sample; do not use the crosswalk's
   ATLAS ids.
3. **The MABINI/FIL7 disagreement** means the feed and the load are not perfectly consistent; phase 1
   must not reconcile.
4. **Retention**: the note does not publish a retention window. Gap detection + `lastChangeAt` make a
   miss visible; do not reset silently.
5. **Removal path** (`facultyId: null`) is unexercised live; tests must cover it.
6. **Contract v3** is additive; SMART does not validate it. Do not reject unknown reasons/categories;
   store as sent.

## 7. Recommended sequence

1. **Now (pre-defense):** FIX-07a only — the retired label on the one live row. Re-freeze.
2. **Post-defense:** FIX-07b phase 1 — history + discrepancy, read-only, flag off by default.
3. **Later:** teacher-facing "why", registrar section history, optional reconciliation with a flag.

## 8. Decisions needed

1. FIX-07a now or after Monday?
2. FIX-07b storage: persisted table (recommended) vs audit-only.
3. UI surface: Class Assignments tab vs a new page.
4. Backfill from 0 (20 rows) vs only new rows.
5. Feature flag default off (recommended) vs on.
