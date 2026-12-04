# SMART → EnrollPro — reply to the SCP core-subject handoff (2026-12-02)

Replying to `ENROLLPRO-TO-SMART-SCP-CORE-SUBJECTS-HANDOFF-2026-11-28.md`.

**Decision: option 1.** `isCore` and `isProgramCore` are now emitted on every
`subjectGrades[]` row of `POST /api/integration/sections/{sectionId or sectionName}/sync-grades`.
No extra endpoint is needed. The fields are additive and optional on your side.

## 1. Contract

```json
{
  "subjectCode": "SCI7",
  "subjectName": "Science 7",
  "isCore": true,
  "isProgramCore": true,
  "T1": 88,
  "T2": 90,
  "T3": 89,
  "finalRating": 89,
  "remarks": "Passed",
  "status": "GRADED"
}
```

| Field | Type | Always present | Meaning |
|---|---|---|---|
| `isCore` | boolean | yes | DepEd JHS core learning area: Filipino, English, Mathematics, Science, Araling Panlipunan, Edukasyon sa Pagpapakatao, TLE, MAPEH. |
| `isProgramCore` | boolean | yes | Retention-critical for the section's SCP program. |

The flags are present for `GRADED`, `PARTIAL`, and `NG` rows, so you can
classify a subject before a final rating exists.

## 2. How SMART resolves the flags

### `isCore`

ATLAS `isCoreCurriculum` is authoritative when present. Legacy rows with a
null classification fall back to the documented DepEd list. The fallback is a
closed code table, not a name-substring heuristic:

- Core: `FIL`, `ENG`, `MATH`, `SCI` (including `SCI_BIO`, `SCI_CHEM`,
  `SCI_ES`, `SCI_PHYS`), `AP`, `ESP`, `TLE` (including TLE branches), `MAPEH`
  (including `MUSIC`, `ARTS`, `PE`, `HEALTH`).
- Not core: Homeroom Guidance, Developmental Reading, `SPA_SPEC`, `SPS_SPEC`,
  `STE_*`, and regular electives.

### `isProgramCore`

| Section `program` | Program-core subjects |
|---|---|
| `REGULAR` | none — always `false` |
| `STE` | STE-scoped subjects + Science, Mathematics, English |
| `SPA` | SPA-scoped subjects |
| `SPS` | SPS-scoped subjects |
| other non-regular SCP | program-scoped subjects + Science, Mathematics |

ATLAS `programCodes` is authoritative. A **non-empty** list is an explicit
allow-list and overrides the table. `[]` means "available to all programs" and
never marks a subject program-core by itself. Legacy `SPA_*`, `SPS_*`, and
`STE_*` codes use the prefix fallback SMART already uses. `SPFL_*` / `SPJ_*` /
`SPR_*` specialization subjects stay `false` until ATLAS declares their
`programCodes`; SMART does not guess a profile for them.

## 3. Acceptance cases

| Case | Expected | Result |
|---|---|---|
| STE `Science 7` | `isCore: true`, `isProgramCore: true` | pass |
| STE `Mathematics 7` | `isCore: true`, `isProgramCore: true` | pass |
| STE `English 7` | `isCore: true`, `isProgramCore: true` | pass |
| STE `Research 7` | `isCore: false`, `isProgramCore: true` | pass |
| SPA `Arts Specialization` | `isCore: false`, `isProgramCore: true` | pass |
| SPA `MAPEH` | `isCore: true`, `isProgramCore: false` | pass |
| SPS `Sports Specialization` | `isCore: false`, `isProgramCore: true` | pass |
| Regular `Filipino 7` | `isCore: true`, `isProgramCore: false` | pass |
| Regular elective | `isCore: false`, `isProgramCore: false` | pass |

The SPA `MAPEH` case is exactly why the flags are explicit: SMART never reads
the word "arts" out of a subject name.

## 4. `learningAreas[]`

This endpoint does not emit a `learningAreas[]` array today. There is no second
representation to mirror the flags onto. If SMART adds one later, the same two
fields will be carried on it.

## 5. Compatibility

- No existing field changes shape or meaning.
- No new request is required.
- EnrollPro may keep its name heuristic until its parser prefers the flags.
- Subject codes are unchanged and remain the stable join key.

## 6. Where this lives

- Contract doc: `docs/ENROLLPRO_GRADE_FETCH_API.md`
- Flags: `server/src/lib/subjectClassificationRules.ts`
- Row assembly: `server/src/lib/enrollproPublish.ts`
- Route: `server/src/routes/integration.ts`
- Tests: `server/src/__tests__/enrollpro-subject-flags.test.ts`
