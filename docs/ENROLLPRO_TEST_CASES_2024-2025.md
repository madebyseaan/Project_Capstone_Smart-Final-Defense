# SMART → EnrollPro — Seeded Test Cases (SY 2024-2025)

Generated from SMART on 2026-12-03. Grading mode: **TRANSMUTED**.

## Purpose

These are the intentional failing learners produced by the admin **EnrollPro cases** seed profile (one STE probation, one BEC/Regular retained, and one BEC/Regular conditionally promoted learner per grade level in Grades 7–9). Use them to verify EnrollPro's program-retention, probation, and promotion rules.

## How EnrollPro should read the data

```http
POST {SMART_BASE_URL}/api/integration/smart/sections/{sectionId}/sync-grades?schoolYear=2024-2025
x-enrollpro-api-key: <shared service key>
```

- Only `FINALIZED` grades are returned.
- `sectionId` accepts the SMART section ID listed below or the section name (case-insensitive).
- `finalRating` = rounded average of the available T1/T2/T3 values.
- Rotation strands are merged into one learning area (e.g. Science), so one merged row = one failure.
- Remedial records are SMART-local and are **not** part of this payload. Judge from the grades.
- `promotionStatus` in the payload is computed from the grades by SMART's DO 13 matrix, not read from a stored flag.

## Summary

| Case | Expected | Found | Grades |
|---|---:|---:|---|
| STE probation | 3 | 3 | 1 failing learning area each |
| BEC/Regular retained | 3 | 3 | 4 failing learning areas each |
| BEC/Regular conditionally promoted | 3 | 3 | 1–2 failing learning areas each |
| Everyone else | — | 83 | No failing learning area |

**Seed check:** PASS — the seeded data matches the intended profile.

## STE probation

### Grade 7 — BONIFACIO — REYES, ERIKA

- **LRN:** 202400000008
- **Section ID:** `cmx66t8i907fpyovewzq3loei`
- **Section:** BONIFACIO (STE)
- **Adviser:** MARIA ANGELA AQUINO
- **Payload promotionStatus (computed from grades):** Conditionally Promoted
- **SMART stored EOSY status (after remedial auto-completion):** Promoted
- **General average:** 89
- **Failing learning areas (1):** Research 7 (71)

| Learning area | T1 | T2 | T3 | Final | Remarks | Core | Program-core |
|---|---:|---:|---:|---:|---|---|---|
| Araling Panlipunan 7 (`AP7`) | 91 | 90 | 93 | 91 | Passed | yes | no |
| Edukasyon sa Pagpapakatao 7 (`ESP7`) | 90 | 91 | 90 | 90 | Passed | yes | no |
| English 7 (`ENG7`) | 90 | 89 | 93 | 91 | Passed | yes | yes |
| Environmental Science 7 (`STE_ENV_SCI7`) | 93 | 90 | 91 | 91 | Passed | no | yes |
| Filipino 7 (`FIL7`) | 90 | 89 | 91 | 90 | Passed | yes | no |
| MAPEH 7 (`MAPEH7`) | 90 | 91 | 91 | 91 | Passed | yes | no |
| Mathematics 7 (`MATH7`) | 92 | 91 | 93 | 92 | Passed | yes | yes |
| Research 7 (`STE_RESEARCH7`) | 71 | 71 | 71 | 71 | Failed | no | yes |
| Science (`SCIENCE`) | 94 | 90 | 90 | 91 | Passed | yes | yes |
| Technology and Livelihood Education 7 (`TLE7`) | 90 | 91 | 93 | 91 | Passed | yes | no |

SMART remedial tracker: Research 7 (orig 71, PASSED, COMPLETED). Not sent to EnrollPro.

**Expected EnrollPro action:** EnrollPro should apply the STE retention rule (DepEd Order No. 55, s. 2010): the learner missed the STE cut-off, so flag **1-year probation**, then transfer to BEC/Regular. Do not publish as a promoted STE learner.

### Grade 8 — MAKATAO — REYES, EDUARDO

- **LRN:** 202300000003
- **Section ID:** `cmx66t8ig07ftyoveqw5ahekr`
- **Section:** MAKATAO (STE)
- **Adviser:** CARLO MIGUEL CASTILLO
- **Payload promotionStatus (computed from grades):** Conditionally Promoted
- **SMART stored EOSY status (after remedial auto-completion):** Promoted
- **General average:** 84
- **Failing learning areas (1):** Biotechnology 8 (71)

| Learning area | T1 | T2 | T3 | Final | Remarks | Core | Program-core |
|---|---:|---:|---:|---:|---|---|---|
| Araling Panlipunan 8 (`AP8`) | 85 | 85 | 85 | 85 | Passed | yes | no |
| Biotechnology 8 (`STE_BIOTECH8`) | 71 | 71 | 71 | 71 | Failed | no | yes |
| Edukasyon sa Pagpapakatao 8 (`ESP8`) | 85 | 85 | 85 | 85 | Passed | yes | no |
| English 8 (`ENG8`) | 85 | 85 | 85 | 85 | Passed | yes | yes |
| Filipino 8 (`FIL8`) | 85 | 85 | 85 | 85 | Passed | yes | no |
| MAPEH 8 (`MAPEH8`) | 86 | 86 | 86 | 86 | Passed | yes | no |
| Mathematics 8 (`MATH8`) | 85 | 85 | 85 | 85 | Passed | yes | yes |
| Research 8 (`STE_RESEARCH8`) | 85 | 85 | 85 | 85 | Passed | no | yes |
| Science (`SCIENCE`) | 85 | 85 | 85 | 85 | Passed | yes | yes |
| Technology and Livelihood Education 8 (`TLE8`) | 86 | 86 | 86 | 86 | Passed | yes | no |

SMART remedial tracker: Biotechnology 8 (orig 71, PASSED, COMPLETED). Not sent to EnrollPro.

**Expected EnrollPro action:** EnrollPro should apply the STE retention rule (DepEd Order No. 55, s. 2010): the learner missed the STE cut-off, so flag **1-year probation**, then transfer to BEC/Regular. Do not publish as a promoted STE learner.

### Grade 9 — ROSE — SANTOS, CHERRY

- **LRN:** 202200000008
- **Section ID:** `cmx66t8ij07fvyovev3uflx32`
- **Section:** ROSE (STE)
- **Adviser:** PAOLO BENJAMIN CRUZ
- **Payload promotionStatus (computed from grades):** Conditionally Promoted
- **SMART stored EOSY status (after remedial auto-completion):** Promoted
- **General average:** 90
- **Failing learning areas (1):** Applied Chemistry 9 (71)

| Learning area | T1 | T2 | T3 | Final | Remarks | Core | Program-core |
|---|---:|---:|---:|---:|---|---|---|
| Applied Chemistry 9 (`STE_APPLIED_CHEM9`) | 71 | 71 | 71 | 71 | Failed | no | yes |
| Araling Panlipunan 9 (`AP9`) | 93 | 93 | 94 | 93 | Passed | yes | no |
| Edukasyon sa Pagpapakatao 9 (`ESP9`) | 92 | 90 | 92 | 91 | Passed | yes | no |
| English 9 (`ENG9`) | 93 | 89 | 93 | 92 | Passed | yes | yes |
| Filipino 9 (`FIL9`) | 93 | 91 | 91 | 92 | Passed | yes | no |
| MAPEH 9 (`MAPEH9`) | 93 | 89 | 93 | 92 | Passed | yes | no |
| Mathematics 9 (`MATH9`) | 93 | 93 | 92 | 93 | Passed | yes | yes |
| Research 9 (`STE_RESEARCH9`) | 93 | 90 | 91 | 91 | Passed | no | yes |
| Science (`SCIENCE`) | 93 | 93 | 93 | 93 | Passed | yes | yes |
| Technology and Livelihood Education 9 (`TLE9`) | 92 | 90 | 90 | 91 | Passed | yes | no |

SMART remedial tracker: Applied Chemistry 9 (orig 71, PASSED, COMPLETED). Not sent to EnrollPro.

**Expected EnrollPro action:** EnrollPro should apply the STE retention rule (DepEd Order No. 55, s. 2010): the learner missed the STE cut-off, so flag **1-year probation**, then transfer to BEC/Regular. Do not publish as a promoted STE learner.

## BEC/Regular retained

### Grade 7 — AGUINALDO — REYES, AARON

- **LRN:** 202400000010
- **Section ID:** `cmx66t8hu07foyovenuutb5lq`
- **Section:** AGUINALDO (REGULAR)
- **Adviser:** CLARISSE JOY BAUTISTA
- **Payload promotionStatus (computed from grades):** Retained
- **SMART stored EOSY status (after remedial auto-completion):** Retained
- **General average:** 77
- **Failing learning areas (4):** Filipino 7 (70); MAPEH 7 (70); Science (70); Technology and Livelihood Education 7 (70)

| Learning area | T1 | T2 | T3 | Final | Remarks | Core | Program-core |
|---|---:|---:|---:|---:|---|---|---|
| Araling Panlipunan 7 (`AP7`) | 83 | 84 | 83 | 83 | Passed | yes | no |
| Edukasyon sa Pagpapakatao 7 (`ESP7`) | 84 | 83 | 83 | 83 | Passed | yes | no |
| English 7 (`ENG7`) | 84 | 84 | 83 | 84 | Passed | yes | no |
| Filipino 7 (`FIL7`) | 70 | 68 | 72 | 70 | Failed | yes | no |
| MAPEH 7 (`MAPEH7`) | 70 | 68 | 72 | 70 | Failed | yes | no |
| Mathematics 7 (`MATH7`) | 84 | 83 | 84 | 84 | Passed | yes | no |
| Science (`SCIENCE`) | 70 | 68 | 72 | 70 | Failed | yes | no |
| Technology and Livelihood Education 7 (`TLE7`) | 70 | 68 | 72 | 70 | Failed | yes | no |

**Expected EnrollPro action:** EnrollPro should **retain** the learner in the same grade level (3 or more failing learning areas).

### Grade 8 — MAKABANSA — BAUTISTA, ISABELLA

- **LRN:** 184435084599
- **Section ID:** `cmx66t8ic07fryove3fbsas23`
- **Section:** MAKABANSA (REGULAR)
- **Adviser:** JOSE GABRIEL DELA CRUZ
- **Payload promotionStatus (computed from grades):** Retained
- **SMART stored EOSY status (after remedial auto-completion):** Retained
- **General average:** 77
- **Failing learning areas (4):** Edukasyon sa Pagpapakatao 8 (70); English 8 (70); Science (70); Technology and Livelihood Education 8 (70)

| Learning area | T1 | T2 | T3 | Final | Remarks | Core | Program-core |
|---|---:|---:|---:|---:|---|---|---|
| Araling Panlipunan 8 (`AP8`) | 84 | 81 | 84 | 83 | Passed | yes | no |
| Edukasyon sa Pagpapakatao 8 (`ESP8`) | 70 | 68 | 72 | 70 | Failed | yes | no |
| English 8 (`ENG8`) | 70 | 68 | 72 | 70 | Failed | yes | no |
| Filipino 8 (`FIL8`) | 83 | 83 | 85 | 84 | Passed | yes | no |
| MAPEH 8 (`MAPEH8`) | 82 | 83 | 85 | 83 | Passed | yes | no |
| Mathematics 8 (`MATH8`) | 84 | 84 | 86 | 85 | Passed | yes | no |
| Science (`SCIENCE`) | 70 | 68 | 72 | 70 | Failed | yes | no |
| Technology and Livelihood Education 8 (`TLE8`) | 70 | 68 | 72 | 70 | Failed | yes | no |

**Expected EnrollPro action:** EnrollPro should **retain** the learner in the same grade level (3 or more failing learning areas).

### Grade 9 — ORCHID — SANTOS, ALEXANDER

- **LRN:** 202200000010
- **Section ID:** `cmx66t8ii07fuyove6vqpjdh4`
- **Section:** ORCHID (REGULAR)
- **Adviser:** CHRISTIAN PAUL FLORES
- **Payload promotionStatus (computed from grades):** Retained
- **SMART stored EOSY status (after remedial auto-completion):** Retained
- **General average:** 77
- **Failing learning areas (4):** Araling Panlipunan 9 (70); Edukasyon sa Pagpapakatao 9 (70); MAPEH 9 (70); Science (70)

| Learning area | T1 | T2 | T3 | Final | Remarks | Core | Program-core |
|---|---:|---:|---:|---:|---|---|---|
| Araling Panlipunan 9 (`AP9`) | 70 | 68 | 72 | 70 | Failed | yes | no |
| Edukasyon sa Pagpapakatao 9 (`ESP9`) | 70 | 68 | 72 | 70 | Failed | yes | no |
| English 9 (`ENG9`) | 83 | 83 | 84 | 83 | Passed | yes | no |
| Filipino 9 (`FIL9`) | 84 | 83 | 85 | 84 | Passed | yes | no |
| MAPEH 9 (`MAPEH9`) | 70 | 68 | 72 | 70 | Failed | yes | no |
| Mathematics 9 (`MATH9`) | 83 | 84 | 83 | 83 | Passed | yes | no |
| Science (`SCIENCE`) | 70 | 68 | 72 | 70 | Failed | yes | no |
| Technology and Livelihood Education 9 (`TLE9`) | 83 | 82 | 84 | 83 | Passed | yes | no |

**Expected EnrollPro action:** EnrollPro should **retain** the learner in the same grade level (3 or more failing learning areas).

## BEC/Regular conditionally promoted

### Grade 7 — AGUINALDO — REYES, ARTHUR

- **LRN:** 202400000024
- **Section ID:** `cmx66t8hu07foyovenuutb5lq`
- **Section:** AGUINALDO (REGULAR)
- **Adviser:** CLARISSE JOY BAUTISTA
- **Payload promotionStatus (computed from grades):** Conditionally Promoted
- **SMART stored EOSY status (after remedial auto-completion):** Promoted
- **General average:** 82
- **Failing learning areas (1):** Edukasyon sa Pagpapakatao 7 (71)

| Learning area | T1 | T2 | T3 | Final | Remarks | Core | Program-core |
|---|---:|---:|---:|---:|---|---|---|
| Araling Panlipunan 7 (`AP7`) | 84 | 84 | 85 | 84 | Passed | yes | no |
| Edukasyon sa Pagpapakatao 7 (`ESP7`) | 71 | 71 | 71 | 71 | Failed | yes | no |
| English 7 (`ENG7`) | 84 | 82 | 83 | 83 | Passed | yes | no |
| Filipino 7 (`FIL7`) | 83 | 82 | 85 | 83 | Passed | yes | no |
| MAPEH 7 (`MAPEH7`) | 86 | 86 | 84 | 85 | Passed | yes | no |
| Mathematics 7 (`MATH7`) | 84 | 84 | 85 | 84 | Passed | yes | no |
| Science (`SCIENCE`) | 83 | 82 | 85 | 83 | Passed | yes | no |
| Technology and Livelihood Education 7 (`TLE7`) | 84 | 82 | 86 | 84 | Passed | yes | no |

SMART remedial tracker: Edukasyon sa Pagpapakatao 7 (orig 71, PASSED, COMPLETED). Not sent to EnrollPro.

**Expected EnrollPro action:** EnrollPro should mark the learner **Conditionally Promoted** (1–2 failing learning areas) and require remedial completion before final promotion.

### Grade 8 — MAKABANSA — REYES, CARLO MIGUEL

- **LRN:** 202300000022
- **Section ID:** `cmx66t8ic07fryove3fbsas23`
- **Section:** MAKABANSA (REGULAR)
- **Adviser:** JOSE GABRIEL DELA CRUZ
- **Payload promotionStatus (computed from grades):** Conditionally Promoted
- **SMART stored EOSY status (after remedial auto-completion):** Promoted
- **General average:** 82
- **Failing learning areas (1):** Science (70)

| Learning area | T1 | T2 | T3 | Final | Remarks | Core | Program-core |
|---|---:|---:|---:|---:|---|---|---|
| Araling Panlipunan 8 (`AP8`) | 84 | 83 | 83 | 83 | Passed | yes | no |
| Edukasyon sa Pagpapakatao 8 (`ESP8`) | 85 | 82 | 84 | 84 | Passed | yes | no |
| English 8 (`ENG8`) | 83 | 83 | 85 | 84 | Passed | yes | no |
| Filipino 8 (`FIL8`) | 83 | 83 | 85 | 84 | Passed | yes | no |
| MAPEH 8 (`MAPEH8`) | 83 | 83 | 83 | 83 | Passed | yes | no |
| Mathematics 8 (`MATH8`) | 83 | 82 | 85 | 83 | Passed | yes | no |
| Science (`SCIENCE`) | 70 | 70 | 70 | 70 | Failed | yes | no |
| Technology and Livelihood Education 8 (`TLE8`) | 83 | 83 | 84 | 83 | Passed | yes | no |

SMART remedial tracker: Science 8 (orig 70, PASSED, COMPLETED). Not sent to EnrollPro.

**Expected EnrollPro action:** EnrollPro should mark the learner **Conditionally Promoted** (1–2 failing learning areas) and require remedial completion before final promotion.

### Grade 9 — ORCHID — SANTOS, ANALYN

- **LRN:** 202200000017
- **Section ID:** `cmx66t8ii07fuyove6vqpjdh4`
- **Section:** ORCHID (REGULAR)
- **Adviser:** CHRISTIAN PAUL FLORES
- **Payload promotionStatus (computed from grades):** Conditionally Promoted
- **SMART stored EOSY status (after remedial auto-completion):** Promoted
- **General average:** 82
- **Failing learning areas (1):** Edukasyon sa Pagpapakatao 9 (70)

| Learning area | T1 | T2 | T3 | Final | Remarks | Core | Program-core |
|---|---:|---:|---:|---:|---|---|---|
| Araling Panlipunan 9 (`AP9`) | 83 | 83 | 83 | 83 | Passed | yes | no |
| Edukasyon sa Pagpapakatao 9 (`ESP9`) | 70 | 70 | 70 | 70 | Failed | yes | no |
| English 9 (`ENG9`) | 84 | 81 | 83 | 83 | Passed | yes | no |
| Filipino 9 (`FIL9`) | 84 | 84 | 86 | 85 | Passed | yes | no |
| MAPEH 9 (`MAPEH9`) | 84 | 83 | 85 | 84 | Passed | yes | no |
| Mathematics 9 (`MATH9`) | 83 | 83 | 85 | 84 | Passed | yes | no |
| Science (`SCIENCE`) | 83 | 83 | 83 | 83 | Passed | yes | no |
| Technology and Livelihood Education 9 (`TLE9`) | 83 | 83 | 86 | 84 | Passed | yes | no |

SMART remedial tracker: Edukasyon sa Pagpapakatao 9 (orig 70, PASSED, COMPLETED). Not sent to EnrollPro.

**Expected EnrollPro action:** EnrollPro should mark the learner **Conditionally Promoted** (1–2 failing learning areas) and require remedial completion before final promotion.

## Verification checklist

- [ ] All nine learners appear with the expected `promotionStatus`.
- [ ] Each learner has exactly the failing learning areas listed (no extra failures).
- [ ] `finalRating` matches the rounded average of T1–T3 for every subject.
- [ ] Rotation strands (Science/TLE) appear as a single merged row.
- [ ] STE learners have `isProgramCore = true` on STE specialized subjects plus Science, Mathematics, and English.
- [ ] No learner outside the list has a failing final rating.
- [ ] Every subject row is `GRADED` (three terms present).
- [ ] EnrollPro applies 1-year probation to the three STE learners (DO 55 s. 2010).
- [ ] EnrollPro retains the three BEC learners with 4 failing learning areas.
- [ ] EnrollPro marks the three BEC learners with 1–2 failing learning areas as Conditionally Promoted.

## Notes

- The seed clears and rewrites all grades for the active school year before seeding. Re-running it is safe for the demo.
- After EOSY, SMART's own remedial tracker is auto-completed so the rollover guard stays clear. The published grades still show the original failing final ratings, which is what EnrollPro must use.
- `Stored EOSY status` may read `PROMOTED` for a conditionally promoted learner whose remedial row was completed; the payload's computed `promotionStatus` remains `Conditionally Promoted`.
