# Teacher departure and advisory ownership — fact check + proposal (2026-12-01)

Written after a challenge: *"are you sure we base advisers on ATLAS?"* This file records
what the code actually does, then proposes the contract change.

---

## 1. Fact check — who writes `Section.adviserId`

**Two writers, different semantics, no precedence rule.**

| Step | Source | Behaviour | Code |
|---|---|---|---|
| 1/5 | **EnrollPro** | Upserts the section and **sets `adviserId` on every run**, including `null` when the payload has no adviser | `server/src/lib/enrollproSync.ts:421-447` |
| 2/5 | **ATLAS** | Reads `/faculty/advisers` and **sets** `adviserId` when it resolves a teacher + section | `server/src/lib/atlasSync.ts:1094-1116` |

Facts that follow from the code:

1. **ATLAS only sets. It never clears.** There is no `adviserId: null` write in `atlasSync.ts`.
2. **EnrollPro can clear**, because it writes `adviserId: teacherId` where `teacherId` may be `null`.
3. **ATLAS runs after EnrollPro** (`syncCoordinator.ts:282`, `:384`), so when ATLAS lists a
   section it overwrites whatever EnrollPro wrote.
4. Consequence: if ATLAS still lists a departed teacher as adviser, they stay attached even
   after EnrollPro clears them.

So the earlier claim "advisers come from ATLAS" was **half right**: ATLAS is the last writer
and usually wins, but EnrollPro is also authoritative for sections ATLAS does not list, and
it is the only side that can clear.

---

## 2. What happens today on each kind of departure

| Event | Assignments | Account | Advisory | Forms |
|---|---|---|---|---|
| **Leave** (temporary) | Unchanged; `coverTeacherId` set (Phase 1A) | Stays active | Unchanged | Unaffected |
| **Transfer / reassignment** | Old row archived `ATLAS_REASSIGNED`, successor linked, grades kept | Stays active | Depends on the two writers above | SF10 fine; SF9 shows the current adviser |
| **Resignation** | Archived by the stale-check (`ATLAS_REASSIGNED` or `ATLAS_STALE_WITH_GRADES`) | **Suspended** when the teacher leaves the EnrollPro roster (`enrollproSync.ts:343-352`, ratio breaker) | **May stay attached** if ATLAS still lists them | SF10 fine; SF9 may print a resigned adviser |

Forms do not depend on the teacher's account. They read grades from assignments, archived or
not. The only form surface tied to a person is the **SF9 adviser line**, which reads
`Section.adviserId`.

---

## 3. Gaps, stated precisely

1. **Dual-source advisory with no precedence rule.** EnrollPro clears, ATLAS re-sets. The
   final value depends on which feed is stale, not on which is right.
2. **ATLAS never clears advisers.** A resigned adviser can persist indefinitely.
3. **Departure is inferred from absence.** No explicit status, no reason, no effective date.
   Leave, resignation, transfer and an upstream glitch all look identical to SMART.
4. **No effective-date handling.** Suspension happens on the next sync after removal, not on
   the HR date.
5. **No successor required.** A departure without a successor leaves the class without an
   active teacher; nothing blocks or prompts.

---

## 4. Proposal — explicit departure events

### 4.1 From ATLAS

```
facultyId, employmentStatus: "ACTIVE" | "ON_LEAVE" | "RESIGNED" | "TRANSFERRED" | "RETIRED",
effectiveDate, successorFacultyId?, adviserOfSection: { sectionName } | null
```

Semantics:

- `ON_LEAVE` → ownership stays, `coveredBy` describes the substitute, account untouched.
- `TRANSFERRED` / `RESIGNED` / `RETIRED` → ownership ends on `effectiveDate`.
- `adviserOfSection: null` means *this teacher is not an adviser*; the section needs one.

### 4.2 SMART behaviour on `RESIGNED` / `RETIRED`

1. On `effectiveDate`: set `User.status = SUSPENDED` with a reason and the date.
2. Archive assignments with reason `ATLAS_DEPARTED` (not `STALE`), linking
   `successorTeacherId` when provided.
3. Advisory: transfer to the successor if given; otherwise **clear `adviserId` and flag the
   section** in Admin → Class Assignments and System Health.
4. Keep grades, snapshots and audit rows. Never delete the user.

### 4.3 Advisory precedence (either side)

Pick one owner and enforce it. Recommendation: **ATLAS is authoritative for advisers**, and
SMART clears any section whose adviser is no longer in a **POPULATED** ATLAS adviser feed.
EnrollPro stops writing `adviserId` (or writes it only as a seed for new sections).

---

## 5. Questions for ATLAS

1. **Who owns adviser assignment — ATLAS or EnrollPro?** Both currently write it.
2. **Will ATLAS send a departure event with an effective date**, or should SMART keep
   inferring from disappearance?
3. **On a mid-term resignation, does ATLAS assign a successor immediately** (as it does for
   transfers), or does the school decide?
4. When a teacher stops advising, **does the adviser feed omit them, or send them with a null
   section?** SMART currently cannot tell "not an adviser" from "not in this payload".

---

## 6. What SMART should fix regardless of the answer

- Clear `adviserId` when the authoritative feed is POPULATED and no longer lists that
  section, and surface the section as "needs an adviser".
- Add a `RESIGNED` / `DEPARTED` archive reason so dashboards stop calling a resignation a
  "transfer".
- Store the effective date when the upstream provides it, and apply suspension then.
