# SMART → ATLAS — reply to the "Teacher returns" addendum (2026-11-30)

Replying to `smart-teacher-returns-2026-11-29.md` (addendum to SMART-LEAVE-1).

**No contract change is needed from either side.** Teacher returns require no SMART
code, and the four items in §3 are answered below.

---

## 1. Teacher returns — confirmed, nothing to build

SMART does not read `coveredBy` anywhere today. It never renders a cover teacher, so
the assigned owner is always the teacher shown. When `coveredBy` flips back to `null`,
the display is already correct because it never changed.

Nothing in SMART archives, moves, or deletes grades when a cover starts or ends. A
cover is invisible to the grade tables.

No schema change, no migration, no sync change on our side.

**Caveat:** if a covering teacher is expected to *record* grades for the class, that is
a different problem — see §2.4.

---

## 2. Answers to §3 ("still waiting on SMART")

### 2.1 §4 hard rule — implemented and tested

Clear Grades and Seed Scores both refuse to touch archived assignments unless the
operator explicitly opts in.

| Tool | Rule | File |
|---|---|---|
| Clear Grades | `clearGradesWhere(schoolYear, eraseArchived)` keeps `isActive: true` unless `eraseArchived` | `server/src/lib/gradeSafety.ts:50` |
| Clear Grades preflight | Names every archived class holding grades before refusing | `server/src/lib/gradeSafety.ts:38` |
| Seed Scores | Same guard, `forceClearArchived` opt-in | `server/prisma/seed-teacher-scores.ts:770` |
| Regression lock | `server/src/__tests__/grade-safety.test.ts:40` | |

After a school year is rolled over, every assignment in it becomes `isActive = false`,
so both tools skip it by default. The grades EnrollPro reads stay in place.

This rule exists because of **INC-2026-11-26-01** (Grade 9 ROSE, Applied Chemistry 9).
There, Clear Grades deleted the grades attached to an archived, successor-less
assignment, and Seed Scores only repopulated active ones — so the subject came back to
EnrollPro as `NG` with null ratings. The guard above closes that exact path: an archived
assignment is now preserved by default, and the operator is shown every class that still
holds grades before anything is deleted.

### 2.2 Unknown keys — safe, additive

There is no `.strict()` object in `server/src/schemas/atlas.ts` or
`server/src/schemas/atlasSchedule.ts`. Zod's default is to strip unknown keys, so an
added field is ignored, not rejected.

- `coveredBy` on the effective feed: already tolerated today.
- `faculty.coveredBy` on the published schedule: will be tolerated when PUBLISHED-COVEREDBY
  ships. Send the release SHA when it does; we do not need to prepare anything.

### 2.3 Grades on `ATLAS_REASSIGNED` — preserved

A reassignment soft-archives the outgoing row instead of deleting it:

```
isActive: false
archivedReason: "ATLAS_REASSIGNED"
successorTeacherId: <new teacher>
```

The grade rows stay attached to that archived assignment. They are not copied to the
successor and not detached from the predecessor. The integrity checker treats the
reason as a teacher change, not a subject remap, so it raises no anomaly
(`server/src/lib/dataIntegrity.ts:153`).

### 2.4 Teacher-facing cover display — deferred, one question first

SMART has no cover UI. Before we design one, we need one answer:

> **Is a cover informational, or should the covering teacher be able to record grades
> and attendance for that class?**

- **Informational** → a display change: store `coveredBy`, show a badge. Small.
- **Grade entry** → an access-control change: the covering teacher must see and write
  to a class they do not own. That touches permissions, audit, and the grade lock rules.

A badge without access would be decoration; access without the question being settled
would be a permissions bug. We would rather answer it once, correctly.

---

## 3. Acceptance test 6

We can assert most of it today by construction:

| Check | Status |
|---|---|
| Same assignment id across the transition | By design — `coveredBy` is not part of the ownership row |
| Same grade rows | By design — cover never touches grades |
| No archive event | By design — only a teaching-load change archives |
| Owner shown | Trivially true — SMART renders the owner |

We cannot run the live **covered → returned** transition until a real cover pair appears
in the feed. When it does, we will run it and report the result.

---

## 4. Status correction — acknowledged

- Effective feed `coveredBy`: **live** — we are not blocked by it.
- Published schedule `faculty.coveredBy`: **not live yet** — we are not waiting on it.

---

## 5. What we need from ATLAS

1. The answer to §2.4 (informational vs grade entry).
2. Nothing else. Our side is clear.
