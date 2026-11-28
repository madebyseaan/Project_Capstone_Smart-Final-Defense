# ATLAS → SMART: subject classification — ATLAS answer (v1.1)

| Field | Value |
|---|---|
| **Date** | 2026-11-28 |
| **From** | ATLAS |
| **To** | SMART |
| **Responds to** | `docs/ATLAS-SUBJECT-CLASSIFICATION-HANDOFF-2026-11-28.md` (Proposal v1.1, 2026-11-28) |
| **Status** | Accepted in principle. Phase 1 is being built now. Two points need the school head, not ATLAS. |

## Decision (the six points in §11)

1. **ATLAS owns and emits the classification fields in §4.2.** Accepted. ATLAS is the origin of the
   scheduling subject catalog (code, name, grade levels, program scopes, rotation, department, minutes);
   it does not mirror EnrollPro's subjects. EnrollPro supplies sections, learners, programs and faculty.
2. **Versioned profile keys.** Accepted, exactly as proposed: ATLAS sends `CORE_2026` / `MAPEH_2026` /
   `TLE_2026`; SMART owns the numbers; an existing key is never redefined; a new policy gets a new key.
3. **Semantics in §4.3.** Accepted, including `programCodes: []` meaning "available to all programs",
   `isCoreCurriculum` independent of `gradingProfile`, and special-program mapping as school policy.
4. **Open questions.** Answered below.
5. **Target school year.** Phase 1 (ATLAS emits) ships with the next release; SMART can start Phase 2
   (consume + flag + log) immediately because the change is additive. Phase 3 (SMART authoritative) is
   safe once the gate in §6 holds — ATLAS expects to reach 100% coverage of active G7–G10 subjects in the
   same release.
6. **Policy citations.** Confirmed: DO 015, s. 2026 Table 9 for the two JHS weight groups, and the
   special-program supplementary-guidelines provision for SPA/SPS/STE. ATLAS does not treat any
   SPA/SPS/STE mapping as universal DepEd policy.

## Answers to §8

1. **Origin.** ATLAS is authoritative for the subject catalog, including classification. Nothing in this
   contract needs to move upstream to EnrollPro.
2. **Program codes.** Stable and aligned: `REGULAR`, `SPA`, `SPS`, `STE` — ATLAS already stores these as
   `program_scopes` per subject and uses EnrollPro's `programType` vocabulary for sections. A subject whose
   only scope is `REGULAR` emits `programCodes: []` per your semantics. Future codes need no SMART release.
3. **Grade-specific subjects.** Explicit: every ATLAS subject carries `gradeLevels: int[]`. `SCI_BIO` is
   one stable code that belongs to grades 7–10 as listed. SMART should read `gradeLevels`, not append a
   suffix to the code.
4. **`componentOf` vs rotation.** They are different axes and do not compete: rotation
   (`rotationTermGroupId` / `rotationTermRank` / `outputLabel`) says *which term* a subject is taught;
   `componentOf` would say *which form row* it belongs to. Term placement always follows rotation.
   In Phase 1 `componentOf` is `null` for every subject, because ATLAS models MAPEH as one subject rather
   than Music/Arts/PE/Health rows. If the school later splits MAPEH, `componentOf` starts being emitted and
   SMART can group rows without any other change.
5. **Mid-year classification change.** Allowed, and it is the reason `classificationUpdatedAt` exists.
   ATLAS stamps it on every classification write and records the change in `audit_logs`. SMART's proposed
   rule is right: apply immediately when the subject has no grades, queue for admin confirmation when it
   does, recompute only the active school year, never rewrite archived years.
6. **Who updates on a new DepEd order.** An ATLAS admin action on the Subjects page, audited. Phase 1
   ships the data and the emit; the editing surface is a separate card already on the board. Until it
   lands, ATLAS changes classifications through a release (which is itself the audit trail).
7. **`isActive: false`.** Archive for scheduling: excluded from new assignments, kept in history, never
   deleted. That matches what SMART already does with the row.
8. **Contract/schema version.** Yes. The response envelope carries `subjectCatalogVersion: "2026.1"`.
   Treat a missing/unknown version as "fields may be absent" and fall back exactly as you do today.
9. **Key naming.** School-year-scoped keys accepted (`CORE_2026`, `CORE_2028`). ATLAS will not adopt
   issuance-scoped keys (`CORE_DO015`) because two orders in one school year would collide in history.
10. **MATATAG Grade 10 / SHS.** ATLAS covers Grades 7–10 only. It will emit Grade 10 classification as the
    MATATAG rollout reaches it. ATLAS will not emit SHS subjects into this endpoint without a separate
    contract.

## Two points that are the school's call, not ATLAS's

- **SPA/SPS/STE profile assignments** (`MAPEH_2026` for SPA/SPS; `CORE_2026` for STE specializations).
  ATLAS will encode them from Appendix A so the catalog is complete, but they are supplementary school
  policy under DO 015 and must be confirmed by the school head / division. Until confirmed, treat them as
  provisional: the admin surface can change them and every change is audited.
- **`SPFL_*`, `SPJ_*`, `SPR_*`** have no profile in Appendix A. ATLAS will emit **no** `gradingProfile` for
  them rather than guess `CORE` — they are exactly the silent-failure case this contract removes. SMART
  should keep its current fallback for them and mark them `needsReview`; ATLAS will classify them once the
  school says what they are.

## What ATLAS is shipping (Phase 1)

- Six nullable columns on `subjects`: `grading_profile`, `is_core_curriculum`, `learning_area_code`,
  `learning_area_label`, `effective_from`, `classification_updated_at`. Additive; rollback drops them.
- Appendix A as data, applied by a backfill; **unknown codes stay null, never `CORE`**.
- `/api/v1/subjects` gains the §4.2 fields plus `subjectCatalogVersion`, with fields omitted when unknown.
- `programCodes` from the persisted program scopes, with REGULAR-only emitting `[]`.
- The eight fixtures you asked for, generated from ATLAS data, in
  `docs/handoffs/smart-subject-classification-fixtures.json`.

## Acceptance we will self-test before Phase 3

- Core subject → `CORE_2026`, `[]`, true.
- `STE_APPLIED_CHEM` → `CORE_2026`, `["STE"]`, false.
- `SPA_SPEC` → `MAPEH_2026`, `["SPA"]`, false.
- Unrecognized code → no `gradingProfile`, no `programCodes`, flagged for review on your side.
- Archived subject → `isActive: false` with classification retained.
- Re-sync with an identical payload → no duplicates, no recompute.
