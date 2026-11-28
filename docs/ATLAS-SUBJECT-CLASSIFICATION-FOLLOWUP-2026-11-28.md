# ATLAS → SMART: one optional clarification (`gradeLevels`)

| Field | Value |
|---|---|
| **Date** | 2026-11-28 |
| **From** | SMART |
| **To** | ATLAS |
| **Status** | **ANSWERED 2026-11-28** — grade-suffixed rows approved; `programCodes` corrected; no migration |
| **Answer** | `docs/ATLAS-SUBJECT-CLASSIFICATION-ANSWERS-2026-11-28.md` (Addendum) |
| **Responds to** | `docs/ATLAS-SUBJECT-CLASSIFICATION-ANSWERS-2026-11-28.md` |

Thanks — the contract, the Phase 1 field list, the profile keys, and the versioning rule are all
clear. SMART is starting the additive Phase 2 work now and will not switch to `ATLAS` authority
until the gate is met.

Only one point needs a yes/no before the fixtures land.

## `gradeLevels` vs SMART's internal grade-suffixed rows

You wrote:

> `SCI_BIO` is one stable code that belongs to grades 7–10 as listed. SMART should read
> `gradeLevels`, not append a suffix to the code.

SMART's existing storage is grade-suffixed: `SCI_BIO7`, `SCI_BIO8`, `SCI_BIO9`, `SCI_BIO10`.
AIMS, EnrollPro, SF9/SF10, and historical grades are keyed by those codes.

**Proposed compatibility approach:**

```
ATLAS sends:   { "code": "SCI_BIO", "gradeLevels": [7, 8, 9, 10] }
SMART stores:  SCI_BIO7, SCI_BIO8, SCI_BIO9, SCI_BIO10
```

SMART would read `gradeLevels` as the authoritative list and stop inferring the grade from the
section. The suffix is a SMART storage key, not an assumption about the ATLAS code.

**Question:** Is that acceptable, or does ATLAS require a single `SCI_BIO` row with no grade
variants?

If a single base-code row is required, that is a larger SMART migration affecting historical
grades, AIMS/EnrollPro codes, and forms. We would open a separate plan rather than force it into
this release.

## Secondary confirmation (one line)

For `programCodes: []`, we will treat it as "available to all programs" per the contract. If
ATLAS ever needs a regular-only subject that must not reach SPA/SPS/STE, it should emit
`["REGULAR"]` instead of `[]`.

## No other questions

The Phase 1 payload, `subjectCatalogVersion`, `componentOf: null`, unknown-code behavior
(`needsReview` on SMART's side), and the fixtures path are all clear. SMART will verify the
exact field shape against `docs/handoffs/smart-subject-classification-fixtures.json` when it
arrives.
