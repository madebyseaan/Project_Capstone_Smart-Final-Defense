# FIX-05b2 — notes

## What shipped

`GET /registrar/export/sf1/:sectionId` now selects the same learners as the
on-screen register:

```ts
enrollments: {
  where: {
    OR: [
      { status: "ENROLLED" },
      { status: "DROPPED", exitReason: { not: null } },
    ],
  },
  include: { student: true },
},
```

No row mapping, sheet, header, or footer code was touched — `mapRemarksCodes`
already wrote `DRP` into the remarks column.

## Workbook assertion result

`sf1-exit-inclusion.test.ts` gained an export case. It calls the route as the
registrar, parses the returned `.xlsx` with ExcelJS and asserts:

| Assertion | Result |
|---|---|
| deceased learner's LRN present in the register rows | pass |
| same row's remarks contain `DRP` | pass |
| ordinary `DROPPED` learner's LRN absent | pass |
| `TRANSFERRED` learner's LRN absent | pass |
| footer total `Q32` = 2 (enrolled + deceased) | pass |

Full suite: 1236 passed / 77 skipped / 0 failed (baseline 1235).

## Template reality (important)

The export route reads `server/School Form 1 (SF 1) School Register.xlsx`.
That file is **not in the repository** (`*.xlsx` is gitignored; only SF6 lives
under `server/assets/forms/`, and there is no SF1 `ExcelTemplate` row). On a
clean checkout the endpoint therefore returns `500` before this change too:

```
template_exists=false
export_status=500  {"message":"Failed to export school register"}
Error: File not found: ...\server\School Form 1 (SF 1) School Register.xlsx
```

The regression test creates a minimal stand-in workbook **only when the real
template is absent**, asserts the inclusion/mapping contract (which is
template-independent), and deletes the stand-in in `afterAll`. If the real
template is present, the test uses it and leaves it untouched.

Production note: the download stays broken until the official SF1 template is
deployed to `server/` (or the route is given a generated fallback). This is a
pre-existing asset gap, not a regression from FIX-05b2.

## Gates

- typecheck 0, server build 0, root build 0, lint 0 errors (1414 warnings),
  server suite 1236 passed / 77 skipped / 0 failed.
- Playwright: N/A — server export only.
- PM2: online, health 200, restarts +1, no new error lines.
