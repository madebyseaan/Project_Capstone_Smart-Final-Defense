# SMART — final status, 2026-12-11 (defense page)

**Base:** `main` @ `7a7c340` + the freeze commit this file ships in.
**System:** SMART (Student Management and Records Tracking) — DepEd JHS (Grades 7–10), roles TEACHER /
ADMIN / REGISTRAR. React 19 + Vite front end, Express 5 + Prisma/PostgreSQL back end.
**Verification evidence:** [`docs/regression/2026-12-09/final/summary.md`](regression/2026-12-09/final/summary.md).

## What changed in this fix wave

Seven audited fixes on top of the earlier realignment work. Each landed with an audit note under
`docs/regression/2026-12-09/<fix>/`, a focused regression test, and a green gate run.

| Fix | Change | Contract |
|---|---|---|
| **FIX-01** | A learner row with no section is held and logged instead of creating a `Section` named `""`. | No blank sections in the data model. |
| **FIX-02 / 02b** | Terminal (transferred/dropped) learners that EnrollPro never sectioned land in a hidden `UNASSIGNED`/grade-8 placeholder section for the year, excluded from pickers, logs and prune. | Every learner has a row; the placeholder is never user-visible. |
| **FIX-03a / 03b / 03c** | Additive term-context read model (`ACTIVE`/`UPCOMING`/`BETWEEN_TERMS`/`ENDED`/`UNSCHEDULED`/`UNKNOWN`), a **fail-closed write gate** on every grade/attendance/finalization write path, and a teacher+admin term state banner. | Grades and attendance are only writable for the term the school is actually in; denials are `423` with a named reason. |
| **FIX-04** | Live EnrollPro leave window (`ON_LEAVE`, effective/until dates, remarks, evidence count) rendered in the admin user list. Read-only, no new columns, no cache. | Personnel leave status is visible without writing to EnrollPro. |
| **FIX-05a** | Registrar records a learner exit (DECEASED) as `Enrollment.exitReason` + `exitEffectiveDate` — a reason, never a status change; idempotent, audited. | `exitReason` is orthogonal to `status`; SF forms read it. |
| **FIX-05b / 05b2 / 05b2b** | SF1 (screen **and** Excel export) and SF10 include a recorded-exit learner with the `DRP` remark, without disturbing promotion math. | Form inclusion = “enrolled **or** dropped with a recorded exit reason”. |
| **FIX-06** | Term-edge hardening: attendance `ENDED` contexts get a date ceiling (`previousTerm.endDate`, fail-closed `UNVERIFIED`), AIMS scores for a future explicit term are skipped and counted (`skippedFutureTerm`), SF1 export returns a clean `503 SF1_TEMPLATE_MISSING` instead of a stack trace. | No writes past the final term end; no silent AIMS mis-dating; no crash on a missing template. |

### Contracts implemented (as proven by the automated suite)

1. **Section integrity** — zero blank sections; one hidden placeholder per year for terminal learners.
2. **Term write gate** — every write path answers from the live term context; denial matrix covered by
   `term-write-guard.test.ts` (ACTIVE/UPCOMING/BETWEEN_TERMS/ENDED/UNSCHEDULED/UNKNOWN, quarter format,
   year mismatch, finalize/unfinalize, attendance ceiling).
3. **Enrollment exit** — reason + effective date, `DROPPED` status retained, surfaced on SF1/SF10.
4. **Personnel leave** — live read of the EnrollPro leave window.
5. **Sync resilience** — EnrollPro/ATLAS unreachable degrades to the local DB; AIMS future-term rows are
   skipped and counted; partial sync is never reported as “fresh”.

## Gates (all green, this pass)

| Gate | Result |
|---|---|
| `pnpm run verify` (typecheck · root build · PWA · server build · lint · server suite) | **exit 0** — lint 0 errors (1414 pre-existing warnings); server suite **1243 passed / 77 skipped / 0 failed** (161 files passed, 14 skipped) |
| `pnpm exec playwright test` (full suite, 65 specs) | **exit 0** — **47 passed / 18 skipped / 0 failed**, every skip a documented data/config guard |
| PM2 | `server` + `client` online, no restart loop, `/api/health` **200 `ok`** |
| Data spot checks (dev DB) | blank sections **0** · placeholder **1** + **1** enrollment · enrollments 2026-2027 **123** (122 ENROLLED + 1 TRANSFERRED) · `exitReason` rows **0** · duplicate enrollments **0** · active year **2026-2027** |
| Acceptance spot tests | **51 / 51 passed** (`enrollpro-placeholder-section`, `term-write-guard`, `enrollpro-faculty-leave`, `enrollment-exit-reason`, `sf1-exit-inclusion`, `sf10-exit-record`) |

## Commit list (fix wave, `d6e4007^..7a7c340`)

```
d6e4007 fix(enrollpro): hold sectionless learners instead of creating a blank section
bde03a3 docs: FIX-01 audit and the FIX-02 workhorse guardrail
0536d51 docs: record feed-to-DB parity in the FIX-02 baseline
24d3b97 fix(fix-02): sectionless terminal learners use hidden UNASSIGNED section
f57533e docs: FIX-02 audit and FIX-02b follow-up
8b8b55f fix(fix-02b): green the suite and hide the placeholder label
785e848 docs: FIX-02b audit (suite green at 1186/0/77)
751820b docs: FIX-03a workhorse guardrail (term read model)
2a7d5cf feat(fix-03a): additive term context read model
c754e23 docs: FIX-03a audit and FIX-03b write-gate guardrail
244e4d3 feat(fix-03b): fail-closed term write gate
1fc46b1 docs: FIX-03b audit and FIX-03b2 playwright fixture fix
a50b7d3 test(fix-03b2): data-honest skip for term finalization guard spec
3d11eb5 docs: FIX-03b2 audit (playwright 2 passed, 2 skipped)
abcaa57 docs: FIX-03c workhorse guardrail (term banner)
73c77dc feat(fix-03c): term state banner for teachers and admin
c77d595 docs: FIX-03c audit (banner verified)
1fb6995 docs: FIX-04 workhorse guardrail (on-leave details)
bfcae1c feat(fix-04): live on-leave details in the admin user list
47bf4f9 docs: FIX-04 audit (on-leave details verified)
bf44d3a docs: FIX-05a workhorse guardrail (record a death)
da1a2bd feat(fix-05a): record a learner exit (deceased) as a reason, not a status
0692fb4 docs: FIX-05a audit (record a death verified)
e122f91 docs: FIX-05b workhorse guardrail (death on SF1/SF10)
893b7da feat(fix-05b): show a recorded death on SF1 and SF10
3cc9421 docs: FIX-05b audit and FIX-05b2 export guardrail
0fba80e fix(fix-05b2): align the SF1 Excel export with the register inclusion rule
3a323ec docs: FIX-05b2 audit (server build red) and buffer-type follow-up
856e80b fix(fix-05b2b): type the ExcelJS workbook read against its own Buffer declaration
1abb72f docs: FIX-05b2b audit (server build green)
08b8011 docs: FIX-06 workhorse guardrail (term edge hardening)
db4e925 fix(fix-06): harden term edges (ENDED attendance ceiling, AIMS future-term skip, SF1 503)
7a7c340 docs: FIX-06 audit and the final verification checklist
```

## Known limitations

1. SF1 **Excel** download needs the DepEd template at
   `server/School Form 1 (SF 1) School Register.xlsx`; returns 503 (`SF1_TEMPLATE_MISSING`) until it is
   placed. The on-screen SF1 is correct.
2. Between terms, grade writes are denied (contract-correct; no grace window).
3. `sf4` is template-only; SMART generates no SF4.
4. `skippedFutureTerm` is not surfaced in the SSE summary or the single-course AIMS response.
5. The migration history has pre-existing drift; new migrations use hand-written SQL + `deploy`.

## Notes for the defense

- The E2E teacher account used for the automated run has **no advisory section** in dev data, so the
  advisory printable specs skip with an explicit data reason; the registrar/teacher/admin/advisory
  surfaces themselves are exercised by the portal smoke specs (all green).
- EnrollPro/ATLAS were intermittently unreachable during the pass; every degradation path was exercised
  and none failed (local-DB fallback, 502/timeout warnings only).
