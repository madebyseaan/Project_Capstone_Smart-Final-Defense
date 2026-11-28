wa# ATLAS → SMART: Subject Classification Contract Handoff

| Field | Value |
|---|---|
| **Date** | 2026-11-28 |
| **From** | SMART (Student Management and Records Tracking) |
| **To** | ATLAS |
| **Status** | Proposal v1.1 — **accepted in principle** (ATLAS answers 2026-11-28) |
| **ATLAS answer** | `docs/ATLAS-SUBJECT-CLASSIFICATION-ANSWERS-2026-11-28.md` |
| **Policy basis** | DepEd Order No. 015, s. 2026 (effective SY 2026-2027); MATATAG Curriculum; three-term school calendar |
| **Scope** | Subject metadata returned by `GET /api/v1/subjects?schoolId={schoolId}` |
| **Related** | `docs/ATLAS-FACULTY-SCOPE-AND-ARCHIVED-SUBJECTS-HANDOFF-2026-10-26.md`, `docs/PROGRAM-SUPPORT-PLAN.md`, `docs/GRADING-SYSTEM-STATUS.md` |

---

## 1. Purpose

SMART currently receives the subject catalog from ATLAS (`code`, `name`, `isActive`, rotation
metadata) and then **guesses** how each subject should be graded from its code prefix.

Examples of the current guesswork:

| Subject code | SMART guesses | Why it matters |
|---|---|---|
| `STE_APPLIED_CHEM` | `CORE` → 20/50/30 | School supplementary policy for STE — confirm |
| `SPA_SPEC` | `MAPEH` → 20/60/20 | School supplementary policy for SPA — confirm |
| `SPS_SPEC` | `MAPEH` → 20/60/20 | School supplementary policy for SPS — confirm |
| `TLE_ICT` | `TLE` → 20/60/20 | DO 015 EPP/TLE group |
| anything unrecognized | `CORE` → 20/50/30 | **Silent wrong weights** |

> **Policy note:** DO 015, s. 2026 Table 9 lists only two JHS groups: core learning areas
> (English, Filipino, Math, Science, AP, GMRC/Values) at 20/50/30, and EPP/TLE and MAPEH at
> 20/60/20. Special-program subjects (SPA/SPS/STE specializations) are not in that table.
> DO 015 allows schools offering special programs to issue supplementary guidelines consistent
> with the order, so the SPA/SPS/STE mappings above are school policy, not a universal DepEd
> rule. The school head/division should confirm them.

This works for today's codes. It does not scale to new programs, renamed subjects, or DepEd
policy changes, because:

1. ATLAS can correct a subject classification, but SMART never re-reads it — `type` is set
   only when the subject row is first created.
2. A new code that does not match a known prefix silently becomes `CORE`.
3. Adding a new special program requires changes in at least four SMART hardcoded lists
   (prefix inference, SF10 row names, SF10 row order, program colors).
4. "CORE" is overloaded: it currently means *grading weight group*, but reads like
   *core curriculum*. Those are different facts.

**Decision requested:** ATLAS becomes the authoritative source for subject **classification
facts** (which program, core vs specialized, which grading profile, which learning area).
SMART continues to implement the **numeric weights** and the grading configuration; the values
themselves come from DepEd policy, not from SMART or ATLAS preference.

### 1.1 Policy basis (verified 2026-11-28)

This proposal is built for the current policy, not a generic future:

| Item | Current basis |
|---|---|
| Assessment and grading | DepEd Order No. 015, s. 2026, effective SY 2026-2027; repeals DO 8, s. 2015 and DO 36, s. 2016 |
| Curriculum | MATATAG Curriculum, phased K–10: SY 2024-2025 K/G1/G4/G7; SY 2025-2026 G2/G5/G8; SY 2026-2027 G3/G6/G9; SY 2027-2028 G10 |
| Term structure | Three terms per school year |
| Grades 4–10 weights | Core learning areas (English, Filipino, Math, Science, AP, GMRC/Values) = 20/50/30; EPP/TLE and MAPEH = 20/60/20 |
| Examination component | ST1 30% + ST2 30% + TE 40% of the examination weight |
| Special programs | DO 015 allows schools offering special programs to issue supplementary guidelines consistent with the order. SPA/SPS/STE weights are therefore school policy, not a universal DepEd table. |
| Zero-based grading | Starts SY 2027-2028 for KS2–KS4. It changes transmutation, not the WW/PT/QA weights. |

Consequences for this contract:

- Grading profiles are **versioned by policy era** (`CORE_2026`, `MAPEH_2026`, `TLE_2026`).
  A future policy gets a new key; an existing key is never redefined.
- The special-program rows in Appendix A are **school supplementary policy** and require
  confirmation by the school head/division.
- The next scheduled changes (MATATAG Grade 10 and zero-based grading in SY 2027-2028) do not
  require a new grading profile. New learning areas are handled by the free-form
  `learningArea`; zero-based grading changes only the transmutation mode.
- The signed DO 015 PDF remains the authoritative citation for Table 9 and the special-program
  provision. The checks above used public DO 015 summaries and DepEd MATATAG rollout pages.

---

## 2. What SMART reads today

From `GET /api/v1/subjects?schoolId={schoolId}`, SMART currently consumes only:

| Field | Used for |
|---|---|
| `id` | teaching-load mapping |
| `code` | stable subject identity |
| `name` | fallback display name (SMART normally keeps its own canonical name) |
| `isActive` | excludes archived subjects from new assignments |
| `rotationTermGroupId` | term rotation (Science / TLE branches) |
| `rotationTermRank` | which term (T1/T2/T3) a branch belongs to |
| `outputLabel` | SF9/SF10 row label for rotated subjects |

ATLAS does **not** currently send: subject type, program affiliation, core/specialized
status, or learning area. SMART infers all of that.

ATLAS already has a precedent for declaring metadata that SMART validates: rotation fields
are consumed and validated (`validateRotationMetadata`) rather than guessed. This proposal
extends that same pattern to classification.

---

## 3. Division of ownership

| Fact | Owner | Notes |
|---|---|---|
| Subject exists; code, name, active/archived | **ATLAS** | already true |
| Which teacher teaches which subject to which section | **ATLAS** | already true |
| Section is REGULAR / SPA / SPS / STE | **EnrollPro** | `Section.program` |
| Subject belongs to which program(s) | **ATLAS** | **proposed** |
| Subject is core curriculum vs program-only | **ATLAS** | **proposed** |
| Subject's learning area / SF row identity | **ATLAS** | **proposed** |
| Subject's grading profile key | **ATLAS** | **proposed** |
| Numeric WW / PT / QA percentages per profile | **SMART** | DepEd policy values, stored as versioned config |
| Per-subject weight exception | **SMART** | admin override, audited |
| Transmutation table, SF layout, grade calculation | **SMART** | out of scope for ATLAS |

The boundary in one sentence:

> **ATLAS says what a subject is. SMART says how it is weighted and rendered.**
>
> SMART's numeric values are the DepEd policy defaults, not a local preference. Admin
> overrides are audited exceptions, and the defaults must match the active DepEd order.

---

## 4. Proposed contract

### 4.1 Endpoint

Keep the existing endpoint and authentication. Add fields to each subject object:

```
GET /api/v1/subjects?schoolId={schoolId}
```

The change is **additive and backward compatible**. Existing consumers must not break if the
new fields are absent.

### 4.2 Field specification

| Field | Type | Required | Semantics |
|---|---|---|---|
| `gradingProfile` | string | Yes (new subjects) | Versioned key describing the grading weight policy, e.g. `CORE_2026`, `MAPEH_2026`, `TLE_2026`. **Not** the numbers. Pattern: `^[A-Z][A-Z0-9_]{2,49}$`. |
| `programCodes` | string[] | Yes | Programs that include this subject. `[]` = available to all programs (core). A regular-only subject emits `["REGULAR"]`. Use the same codes as EnrollPro `programType`: `REGULAR`, `SPA`, `SPS`, `STE`, and future codes. |
| `isCoreCurriculum` | boolean | Yes | `true` = core learning area for all learners. `false` = program-specific / specialized / additional. Independent of `gradingProfile`. |
| `learningArea` | object | Yes | Canonical learning area used for form rows. `{ "code": "SCIENCE", "label": "Science" }`. Replaces SMART's hardcoded name table. |
| `componentOf` | string \| null | Optional (phase 2) | Parent learning area when this subject is a component, e.g. `MUSIC`/`ARTS`/`PE`/`HEALTH` → `"MAPEH"`. `null` = own row. |
| `displayOrder` | integer \| null | Optional (phase 2) | Hint for form row ordering. SMART may override for layout. |
| `effectiveFrom` | string \| null | Optional | School year from which this classification applies, e.g. `"2026-2027"`. SMART uses it to select the matching profile version. |
| `classificationUpdatedAt` | ISO timestamp \| null | Recommended | Lets SMART detect classification changes without diffing every field. |

Existing fields (`id`, `code`, `name`, `isActive`, rotation fields) keep their current
semantics.

### 4.3 Semantics rules

1. **`gradingProfile` is a versioned key, not a percentage.**
   ATLAS declares `CORE_2026`; SMART maps it to `20/50/30` in its own config table. A future
   policy gets a new key (e.g. `CORE_2028`); an existing key is **never redefined**. This keeps
   historical school years reproducible. If DepEd changes the percentages, SMART adds the new
   profile and recomputes only the school years that use it — ATLAS does not need a release.

2. **`programCodes: []` means "not program-specific".**
   A core subject such as `FIL` is `[]` + `isCoreCurriculum: true`.
   A SPA specialization is `["SPA"]` + `isCoreCurriculum: false`.
   A subject shared by SPA and SPS is `["SPA", "SPS"]`.

3. **The two axes are independent.**
   - Core curriculum + all programs: `FIL`, `ENG`, `MATH`, `SCI`, `AP`, `ESP`, `MAPEH`, `TLE`.
   - Core curriculum + one program: possible (e.g. a program-specific core replacement).
   - Specialized + one program: `SPA_SPEC`, `SPS_SPEC`, `STE_APPLIED_CHEM`.
   - Specialized + all programs: should not normally occur; flag it if it does.

4. **`learningArea` is canonical and display-safe.**
   ATLAS may continue sending abbreviated `name` values (e.g. `"Sci Bio"`). SMART will use
   `learningArea.label` for forms, so `name` no longer needs to be form-perfect.

5. **Unknown values must not crash or silently reclassify.**
   If SMART receives an unknown `gradingProfile` or `programCode`, it will:
   - keep the subject usable,
   - fall back to the current classification for that sync,
   - mark the subject `needsReview`,
   - surface it in the admin review queue and health check.

6. **Classification changes are idempotent.**
   Re-sending the same payload must not create duplicates or trigger grade recomputation.
   A changed `gradingProfile` on a subject with existing grades requires an explicit SMART
   admin confirmation before stored grades are re-derived.

7. **`isActive: false` means "no longer offered".**
   SMART keeps the subject row and history; it does not delete it. (This also resolves an
   existing open question from the archived-subjects handoff.)

8. **Zero-based grading does not change the weights.**
   DO 015 moves KS2–KS4 to zero-based grading in SY 2027-2028. That changes how the Initial
   Grade becomes a Term Grade (transmutation vs direct), not the WW/PT/QA percentages. No new
   `gradingProfile` is required for that transition.

9. **Special-program profiles are supplementary policy.**
   DO 015 permits schools offering special programs to issue supplementary guidelines. The
   SPA/SPS/STE profile assignments are therefore confirmed by the school head/division, not
   inferred by ATLAS or SMART from the subject name.

### 4.4 Example payloads

**Core subject**

```json
{
  "id": 101,
  "code": "FIL",
  "name": "Filipino",
  "isActive": true,
  "gradingProfile": "CORE_2026",
  "programCodes": [],
  "isCoreCurriculum": true,
  "learningArea": { "code": "FILIPINO", "label": "Filipino" },
  "componentOf": null,
  "effectiveFrom": "2026-2027",
  "classificationUpdatedAt": "2026-05-12T08:00:00Z"
}
```

**MAPEH component**

```json
{
  "id": 108,
  "code": "MUSIC",
  "name": "Music",
  "isActive": true,
  "gradingProfile": "MAPEH_2026",
  "programCodes": [],
  "isCoreCurriculum": true,
  "learningArea": { "code": "MAPEH", "label": "MAPEH" },
  "componentOf": "MAPEH",
  "effectiveFrom": "2026-2027"
}
```

**SPA specialization**

```json
{
  "id": 301,
  "code": "SPA_SPEC",
  "name": "Special Program in the Arts: Specialization",
  "isActive": true,
  "gradingProfile": "MAPEH_2026",
  "programCodes": ["SPA"],
  "isCoreCurriculum": false,
  "learningArea": {
    "code": "SPA_SPECIALIZATION",
    "label": "Special Program in the Arts: Specialization"
  },
  "componentOf": null,
  "effectiveFrom": "2026-2027"
}
```

**STE specialization**

```json
{
  "id": 401,
  "code": "STE_APPLIED_CHEM",
  "name": "Applied Chemistry",
  "isActive": true,
  "gradingProfile": "CORE_2026",
  "programCodes": ["STE"],
  "isCoreCurriculum": false,
  "learningArea": { "code": "STE_APPLIED_CHEM", "label": "Applied Chemistry" },
  "componentOf": null,
  "effectiveFrom": "2026-2027"
}
```

> Note the key point in the STE example: **specialized for STE, but follows the core grading
> profile.** Today SMART gets this right only because the code starts with `STE_`. Under the
> contract it is declared, not guessed.

### 4.5 Profile registry (initial)

SMART will maintain the numeric values. Proposed initial keys:

| Profile key | WW | PT | QA | Used by |
|---|---|---|---|---|
| `CORE_2026` | 20 | 50 | 30 | English, Filipino, Math, Science, AP, GMRC/Values; STE specializations |
| `MAPEH_2026` | 20 | 60 | 20 | MAPEH components; SPA/SPS specializations (school supplementary policy) |
| `TLE_2026` | 20 | 60 | 20 | EPP/TLE |

Notes:

- The `2026` suffix means "DO 015, s. 2026, effective SY 2026-2027". It is not a calendar
  guess.
- MAPEH and TLE share the same numbers today but remain separate keys so a future policy can
  diverge them.
- `MATH_SCIENCE_DEFAULT` is **retired**. DO 015 places Math and Science at 20/50/30, the same
  as the core learning areas. ATLAS must not emit it.
- A future policy gets a new key (`CORE_2028`, etc.). Existing keys are immutable.

ATLAS only sends the key. Adding a new profile later does not require a SMART schema
migration; it requires a new config row.

### 4.6 Profile versioning and curriculum changes

This is the part that makes the contract survive the next curriculum:

1. **New policy, new key.** When DepEd changes weights or a new curriculum changes the
   learning-area structure, SMART adds a new profile key (e.g. `CORE_2028`). It never edits
   `CORE_2026`.
2. **Agree before emit.** ATLAS and SMART agree on the new key before ATLAS starts sending it.
   SMART deploys the config row first, then ATLAS emits the key in a later release.
3. **Unknown key is safe.** If ATLAS emits a key SMART does not know yet, SMART falls back for
   that sync and flags the subject `needsReview`; it does not silently apply a default weight.
4. **New learning areas need no release.** `learningArea` is free-form. A new MATATAG subject
   or a renamed learning area is just a new `{ code, label }` pair.
5. **Zero-based grading needs no new profile.** SY 2027-2028 changes transmutation, not
   WW/PT/QA weights.
6. **SHS is out of scope for now.** SMART serves Grades 7–10. The same model can extend to SHS
   later, but SHS weights and tracks are a separate contract.

### 4.7 What we are **not** asking ATLAS to own

- Numeric WW/PT/QA percentages (SMART config).
- Transmutation table.
- SF10/SF9 layout, row order, or print formatting.
- Grade calculation, promotion, remedial rules.
- Per-section or per-teacher weight overrides.

---

## 5. What SMART will do after adoption

### 5.1 Resolution precedence (transitional)

1. `Subject`-level admin override (existing behavior).
2. ATLAS-declared `gradingProfile` → SMART profile config for the subject's `effectiveFrom`.
3. Legacy code-prefix inference (temporary fallback).
4. Generic fallback `20/50/30` (last resort, flagged).

### 5.2 New stored metadata

SMART will add, per subject:

- `classificationSource`: `ATLAS` | `INFERRED` | `ADMIN`
- `classificationUpdatedAt`
- `needsReview` / review reason

This makes drift visible. Today there is no way to tell an ATLAS-declared type from a guessed
one.

### 5.3 Reclassification safety

When an ATLAS-declared profile differs from the current SMART type:

- If the subject has **no grades**, apply immediately and log.
- If the subject has **grades**, queue for admin confirmation.
- Recompute only the active school year by default. Never silently rewrite archived years.
- Audit the change and the recompute count.

### 5.4 Admin surface

A "Subject Classification" review table showing:

| Code | Name | ATLAS profile | ATLAS programs | SMART profile | Source | Needs review |
|---|---|---|---|---|---|---|

Admins can fix an override but cannot silently change the ATLAS-declared classification
without an audit entry.

---

## 6. Migration and rollout

| Phase | Owner | Change | Compatibility |
|---|---|---|---|
| **0. Agree** | ATLAS + SMART | Confirm fields, semantics, initial keys (`CORE_2026`, `MAPEH_2026`, `TLE_2026`), and that ATLAS is the origin of the catalog | No code |
| **1. ATLAS emits** | ATLAS | Add fields to `/subjects`; leave them optional | Existing SMART sync unaffected |
| **2. SMART consumes** | SMART | Read fields, store source/flags, log mismatches vs legacy inference | Legacy inference still authoritative on conflict |
| **3. SMART switches** | SMART | ATLAS-declared profile becomes authoritative; prefix inference only for missing fields | One school year of dual-read |
| **4. Cleanup** | SMART | Remove prefix inference, startup SPA/SPS patch, hardcoded SF10 name/order tables where `learningArea` covers them | Requires full ATLAS coverage |

Suggested gate for Phase 3: 100% of active subjects in the current school year have
`gradingProfile`, `programCodes`, `isCoreCurriculum`, and `learningArea`, and every emitted
profile key has an effective-dated SMART config row.

---

## 7. Acceptance criteria

| Case | Expected |
|---|---|
| Subject with `gradingProfile: "CORE_2026"` | SMART resolves 20/50/30 |
| Subject with `gradingProfile: "MAPEH_2026"` | SMART resolves 20/60/20 |
| `STE_APPLIED_CHEM` + `["STE"]` + `false` + `CORE_2026` | STE badge; core weights; SF10 own row; GA includes it |
| `SPA_SPEC` + `["SPA"]` + `false` + `MAPEH_2026` | SPA badge; MAPEH weights; own SF10 row |
| `programCodes: []` + `isCoreCurriculum: true` | No program badge; available to all sections |
| Unknown `gradingProfile` | Subject stays usable; `needsReview` set; no silent reclassification |
| Unknown `programCode` | Same as above; mismatch logged |
| Legacy subject with no new fields | Falls back to prefix inference; flagged `INFERRED` |
| Classification changes on a subject with grades | Admin confirmation required; recompute scoped to active SY |
| Re-sync with identical payload | No duplicate subjects, no recompute, no audit noise |
| Future policy changes weights | New key (e.g. `CORE_2028`) added; `CORE_2026` and historical grades unchanged |
| Zero-based grading starts SY 2027-2028 | Weights unchanged; only the term-grade mode changes |
| Special-program mapping | School head/division confirms SPA/SPS/STE profile before it is treated as policy |
| `isActive: false` | Subject excluded from new assignments; history preserved |

### Test fixtures requested from ATLAS

Please provide one real payload per category:

1. Core subject (`FIL` or `ENG`).
2. MAPEH component (`MUSIC`).
3. TLE strand (`TLE_ICT`).
4. SPA specialization.
5. SPS specialization.
6. STE specialization (`STE_APPLIED_CHEM`).
7. A rotated subject (`SCI_BIO` or `TLE_*`) with rotation metadata.
8. An archived subject (`isActive: false`).

---

## 8. Open questions for ATLAS

1. **Is ATLAS the origin of the subject catalog, or does it mirror EnrollPro / manual setup?**
   If ATLAS only mirrors, can it still own the classification fields, or should the ask move
   upstream?
2. **Are program codes stable and aligned with EnrollPro?**
   We propose `REGULAR`, `SPA`, `SPS`, `STE`, with future codes added without a SMART release.
3. **How are grade-specific subjects represented?**
   Base code plus grade suffix (`SCI_BIO` + 7/8/9/10), or explicit `gradeLevels`? SMART
   currently appends the grade number.
4. **Can `componentOf` and rotation metadata coexist?**
   Example: `SCI_BIO` is both a Science component and a term-rotated subject. Which grouping
   should SMART prioritize for SF10?
5. **Can classification change mid-school-year?**
   If yes, how should SMART treat grades already recorded under the previous classification?
6. **Who updates classification when DepEd issues a new order?**
   Is there an ATLAS admin workflow, and can it produce an audit trail?
7. **What is the expected `isActive: false` lifecycle?**
   Permanent archive, or temporary hide? This affects historical SF10 rows.
8. **Can `/subjects` expose a contract/schema version?**
   This lets SMART fail closed on incompatible payloads instead of guessing.
9. **How should profile keys be named when policy changes?**
   We propose school-year-scoped keys (`CORE_2026`, `CORE_2028`) so historical years remain
   reproducible. Is that acceptable to ATLAS, or would ATLAS prefer issuance-scoped keys
   (`CORE_DO015`)?
10. **Will ATLAS emit classification for MATATAG Grade 10 (SY 2027-2028) and the strengthened
    SHS curriculum?**
    If SHS is out of scope, confirm that ATLAS will not emit SHS subjects into this endpoint
    without a separate contract.

---

## 9. Appendix A — Current SMART inference (for confirmation)

This is what SMART does today. Please confirm or correct each row. The "Proposed" columns are
what we suggest ATLAS declare under the new contract.

> **Special-program rows are school policy.** DO 015 Table 9 does not list SPA/SPS/STE
> specializations; the order allows schools offering special programs to issue supplementary
> guidelines. The `MAPEH_2026`/`CORE_2026` assignments for those rows require confirmation by
> the school head/division.

| Code pattern | Current SMART type | Current weights | Proposed profile | Proposed programs | Core? | Proposed learning area |
|---|---|---|---|---|---|---|
| `FIL`, `ENG`, `MATH`, `SCI`, `AP`, `ESP` | CORE | 20/50/30 | `CORE_2026` | `[]` | true | respective subject |
| `SCI_BIO`, `SCI_CHEM`, `SCI_ES` | CORE | 20/50/30 | `CORE_2026` | `[]` | true | Science (rotation branches) |
| `MAPEH` | MAPEH | 20/60/20 | `MAPEH_2026` | `[]` | true | MAPEH |
| `MUSIC`, `ARTS`, `PE`, `HEALTH` | MAPEH | 20/60/20 | `MAPEH_2026` | `[]` | true | MAPEH (component) |
| `TLE`, `TLE_*`, `EPP*` | TLE | 20/60/20 | `TLE_2026` | `[]` | true | TLE |
| `SPA_SPEC`, `SPA_*` | MAPEH | 20/60/20 | `MAPEH_2026` | `["SPA"]` | false | SPA Specialization |
| `SPS_SPEC`, `SPS_*` | MAPEH | 20/60/20 | `MAPEH_2026` | `["SPS"]` | false | SPS Specialization |
| `STE_RESEARCH` | CORE | 20/50/30 | `CORE_2026` | `["STE"]` | false | Research |
| `STE_BIOTECH` | CORE | 20/50/30 | `CORE_2026` | `["STE"]` | false | Biotechnology |
| `STE_ENV_SCI` | CORE | 20/50/30 | `CORE_2026` | `["STE"]` | false | Environmental Science |
| `STE_APPLIED_CHEM` | CORE | 20/50/30 | `CORE_2026` | `["STE"]` | false | Applied Chemistry |
| `STE_APPLIED_PHYS` | CORE | 20/50/30 | `CORE_2026` | `["STE"]` | false | Applied Physics |
| `STE_ROBOTICS` | CORE | 20/50/30 | `CORE_2026` | `["STE"]` | false | Robotics |
| `DEVL_READING` | CORE | 20/50/30 | `CORE_2026` (confirm) | `["SPA","SPS"]` | false (confirm) | Developmental Reading |
| `SPFL_*`, `SPJ_*`, `SPR_*` | CORE (fallback) | 20/50/30 | none (ATLAS emits no profile) | TBD | TBD | TBD |
| `HG*` | CORE | 20/50/30 | `CORE_2026` (confirmed) | `[]` | false (non-promotional) | Homeroom Guidance |

> `programCodes: []` means "available to all programs". A regular-only subject emits
> `["REGULAR"]`, not `[]`.
>
> Rotating Science branches (`SCI_BIO`, `SCI_CHEM`, `SCI_ES`) are each one term of one Science
> class: `isCoreCurriculum: true`, `programCodes: []`, `CORE_2026`. Rotation metadata handles
> term placement; they are not STE/special-program extras.

Two rows deserve explicit confirmation:

- **`STE_APPLIED_CHEM`** — currently core weights. Is that the school's approved supplementary
  policy for STE in SY 2026-2027?
- **`SPFL_*`, `SPJ_*`, `SPR_*`** — ATLAS emits no profile for them. SMART keeps the current
  fallback and flags them `needsReview` until the school classifies them.

The SPA/SPS rows are also school supplementary policy, not a DepEd universal mapping. The
school head/division should confirm all three program mappings before ATLAS encodes them.

---

## 10. Appendix B — Current SMART implementation (traceability)

For SMART developers, not required reading for ATLAS:

| Concern | Location |
|---|---|
| Prefix → type inference | `server/src/lib/atlasUtils.ts:34-49` |
| Subject creation from ATLAS | `server/src/lib/atlasSync.ts:334-392` |
| Schedule-driven subject creation | `server/src/lib/atlasScheduleSync.ts:363-377` |
| Startup SPA/SPS reclassification patch | `server/src/index.ts:134-163` |
| Default profile weights | `server/src/routes/admin-sub/grading.ts:44-49`, `:160-165` |
| Runtime weight resolution | `server/src/routes/grades-sub/helpers.ts:272-306` |
| Per-subject override columns | `server/prisma/schema.prisma:171-173` |
| Profile config table | `server/prisma/schema.prisma:658-667` |
| Subject type enum | `server/prisma/schema.prisma:747-752` |
| SF10 row names/order | `src/pages/registrar/components/sf10Utils.ts:2-22` |
| Grade recompute on config change | `server/src/lib/gradeRecalc.ts:50-110` |

---

## 11. Decision requested

> **Answered 2026-11-28** — see `docs/ATLAS-SUBJECT-CLASSIFICATION-ANSWERS-2026-11-28.md`.
> The list below is retained for traceability.

Please confirm:

1. ATLAS can own and emit the classification fields in §4.2.
2. The versioned profile-key model in §4.5–§4.6 (ATLAS sends keys such as `CORE_2026`;
   SMART owns the numeric values; existing keys are never redefined).
3. The semantics in §4.3, especially `programCodes: []`, the independence of
   `isCoreCurriculum` from `gradingProfile`, and the special-program supplementary-policy
   rule.
4. Answers to the open questions in §8.
5. A target school year for Phase 1 (emit) and Phase 3 (SMART switches to ATLAS as
   authoritative).
6. Confirmation that DO 015 Table 9 and the special-program supplementary-guidelines provision
   are the correct policy citations for this contract.

Once confirmed, SMART will implement Phase 2 (consume + flag + log) without changing current
grading behavior, then run one school year of dual-read before removing the legacy prefix
inference.
