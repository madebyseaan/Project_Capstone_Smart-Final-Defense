# Authoritative Term Integration

Last reviewed: 2026-12-08
Consumers: SMART, ATLAS, AIMS, MRF

EnrollPro owns the active school year, term format, ordered term identities,
display labels, date ranges, active term, and the effective system date.
Companion systems must consume this contract. They must not create local term
identities, labels, or active-term state, and must not use their own server clock
for term logic.

## Authentication

Both term endpoints require an approved server-side integration key through
either `X-Integration-Key` or `Authorization: Bearer <key>`. Keys must never be
sent to browser JavaScript or written to logs.

`GET /api/settings/public` is public and does not require a key.

## Effective date and time

Companions must use EnrollPro's effective date for every term-dependent action.
This includes Time Machine mocked dates.

### Where to fetch

Preferred source, available with any term call:

`GET /api/integration/v1/active-term`

| Field | Meaning |
| --- | --- |
| `currentDate` | Effective Manila calendar date, `YYYY-MM-DD`. |
| `currentDateTime` | Effective ISO timestamp. Already includes the mocked date. |
| `timeSource` | `SYSTEM` or `MOCKED`. |

Fallback when the date is needed before a term call:

`GET /api/settings/public`

| Field | Meaning |
| --- | --- |
| `currentSystemDate` | ISO timestamp of EnrollPro's effective "now". Already includes the mocked date override. |
| `systemDateOverride` | Raw Time Machine override, or `null`. Diagnostic only. |
| `isTimeMachineEnabled` | Whether Time Machine is enabled. |
| `systemPhase` | Academic phase such as `OFFICIAL_ENROLLMENT`, `CLASSES_ONGOING`, `EOSY_CLOSING`. |

### Rules

1. Do **not** use the companion's `Date.now()`, database `NOW()`, or container
   clock for term logic.
2. `currentSystemDate` and `currentDateTime` are already effective values. If
   Time Machine is on, they are mocked. Do not apply `systemDateOverride` again.
3. Convert to `Asia/Manila` before comparing against term start/end dates.
4. Do not send `x-mock-date`. That header is an EnrollPro-internal testing
   control, not a companion API.
5. Re-fetch at least:
   - once at startup,
   - before every grading, attendance, or term-write operation,
   - after a rollover webhook,
   - when a cached value is older than 5 minutes.
6. Cache keys must include the EnrollPro school year ID. Never reuse a cached
   effective date across school years.

### Example

```json
{
  "currentSystemDate": "2026-05-15T02:00:00.000Z",
  "systemDateOverride": "2026-05-15T02:00:00.000Z",
  "isTimeMachineEnabled": true,
  "systemPhase": "OFFICIAL_ENROLLMENT"
}
```

In `Asia/Manila`, `2026-05-15T02:00:00.000Z` is `2026-05-15 10:00`.

## Ordered school-year contract

`GET /api/integration/v1/school-year`

An optional canonical positive base-10 integer `schoolYearId` returns that
year's contract. Fractions, suffixes, scientific notation, signs, leading
zeros, blank values, unsafe integers, and duplicate query values return
`400 SCHOOL_YEAR_ID_INVALID`. Without it, EnrollPro returns the authoritative
active year. Legacy date properties remain in the payload for existing SMART and
AIMS consumers; new consumers must use `terms`.

Trimester example:

```json
{
  "data": {
    "id": 12,
    "yearLabel": "2030-2031",
    "termFormat": "TRIMESTER",
    "terms": [
      { "identity": "T1", "displayLabel": "TERM 1", "order": 1, "startDate": "2030-06-03", "endDate": "2030-09-06" },
      { "identity": "T2", "displayLabel": "TERM 2", "order": 2, "startDate": "2030-09-07", "endDate": "2030-12-18" },
      { "identity": "T3", "displayLabel": "TERM 3", "order": 3, "startDate": "2031-01-04", "endDate": "2031-04-08" }
    ],
    "term1Start": "2030-06-03T00:00:00.000Z",
    "term1End": "2030-09-06T00:00:00.000Z",
    "term2Start": "2030-09-07T00:00:00.000Z",
    "term2End": "2030-12-18T00:00:00.000Z",
    "term3Start": "2031-01-04T00:00:00.000Z",
    "term3End": "2031-04-08T00:00:00.000Z",
    "term4Start": null,
    "term4End": null
  }
}
```

Quarter example:

```json
{
  "data": {
    "id": 13,
    "yearLabel": "2031-2032",
    "termFormat": "QUARTERS",
    "terms": [
      { "identity": "T1", "displayLabel": "QUARTER 1", "order": 1, "startDate": "2031-06-02", "endDate": "2031-08-15" },
      { "identity": "T2", "displayLabel": "QUARTER 2", "order": 2, "startDate": "2031-08-16", "endDate": "2031-10-31" },
      { "identity": "T3", "displayLabel": "QUARTER 3", "order": 3, "startDate": "2031-11-03", "endDate": "2032-01-30" },
      { "identity": "T4", "displayLabel": "QUARTER 4", "order": 4, "startDate": "2032-02-02", "endDate": "2032-04-10" }
    ]
  }
}
```

`TRIMESTER` returns exactly `T1` through `T3`. `QUARTERS` returns exactly `T1`
through `T4`. Dates are inclusive Philippine calendar dates in `YYYY-MM-DD`
format. Display labels are stored by EnrollPro and are returned unchanged.

## Active term

`GET /api/integration/v1/active-term`

```json
{
  "data": {
    "schoolYearId": 12,
    "schoolYearLabel": "2030-2031",
    "termFormat": "TRIMESTER",
    "termState": "ACTIVE",
    "currentDate": "2030-06-12",
    "currentDateTime": "2030-06-12T02:00:00.000Z",
    "timeSource": "SYSTEM",
    "activeTerm": "T1",
    "activeTermLabel": "TERM 1",
    "upcomingTerm": {
      "identity": "T2",
      "displayLabel": "TERM 2",
      "order": 2,
      "startDate": "2030-09-07",
      "endDate": "2030-12-18",
      "daysUntilStart": 87,
      "startsWithinDays": false
    },
    "previousTerm": null
  }
}
```

`activeTerm` is populated only when the effective Manila date falls inside one
configured term, or when EnrollPro has an authoritative active-term selection
that is not overridden by Time Machine. Otherwise it is `null`; `termState`
explains the window. This endpoint does not provide an active term for an
explicitly requested historical year.

TERM 1 is never marked `ACTIVE` during the rollover gap. That would let SMART and
AIMS write grading and attendance data for a term that has not started.

### Rollover gap example

Before the first term starts:

```json
{
  "data": {
    "schoolYearId": 12,
    "schoolYearLabel": "2026-2027",
    "termFormat": "TRIMESTER",
    "termState": "UPCOMING",
    "currentDate": "2026-05-15",
    "currentDateTime": "2026-05-15T02:00:00.000Z",
    "timeSource": "MOCKED",
    "activeTerm": null,
    "activeTermLabel": null,
    "upcomingTerm": {
      "identity": "T1",
      "displayLabel": "TERM 1",
      "order": 1,
      "startDate": "2026-06-03",
      "endDate": "2026-09-06",
      "daysUntilStart": 19,
      "startsWithinDays": true
    },
    "previousTerm": null
  }
}
```

`activeTerm: null` is valid. `termState` explains why. It does not mean "use
TERM 1". The same endpoint returns the effective date and the pre-term /
between-term windows.

### `termState` values

| Value | Meaning |
| --- | --- |
| `UPCOMING` | Current date is before the first term of the school year. |
| `ACTIVE` | Current date falls inside one configured term. |
| `BETWEEN_TERMS` | Current date falls after one term and before the next. |
| `ENDED` | Current date is after the last configured term. |
| `UNSCHEDULED` | The school year has no usable term dates. Fail closed for writes. |

Rules:

- `ACTIVE`: `activeTerm` is populated, `upcomingTerm` is the next term or `null`.
- `UPCOMING`: `activeTerm` is `null`, `upcomingTerm` is TERM 1.
- `BETWEEN_TERMS`: `activeTerm` is `null`, `previousTerm` and `upcomingTerm` are
  populated.
- `ENDED`: `activeTerm` is `null`, `previousTerm` is the final term,
  `upcomingTerm` is `null`.
- `timeSource`: `SYSTEM` or `MOCKED`. Always derive from EnrollPro's effective
  date, never from the companion clock.
- `currentDate` is the Manila calendar date used for term comparison.
- `daysUntilStart` is present on `upcomingTerm`; `startsWithinDays` is true when
  the term starts within 30 days.

## Required behavior while no term is active

| System | Before the first term starts | After the last term ends |
| --- | --- | --- |
| ATLAS | Show the school year and term schedule. Do not open term-scoped teacher loads or evaluations. Keep prior-term history read-only. | Lock all term-scoped writes. Mark the year as awaiting EOSY/rollover. |
| AIMS | Do not require a term for profile or document work. Disable term-scoped academic writes until a term is active. | Lock term-scoped academic writes. Keep records readable. |
| SMART | Show the incoming term and its dates. Do not create grade or attendance rows for a term that has not started. | Lock grade encoding. Keep published grades read-only. |
| MRF | Keep requests term-agnostic until a term is active. | Block new term-scoped requests. |

General rules:

1. Never synthesize `T1`.
2. Never create a term row locally.
3. Never treat a missing active term as an error for read-only screens.
4. Block only term-scoped writes. Profile, document, and roster reads may stay
   available.
5. Keep previously published term data read-only.
6. Display "Term not yet active" and the upcoming term dates when known.

## Rollover sequence

1. EnrollPro activates the new school year.
2. EnrollPro publishes the ordered term contract for the new year.
3. If today is before TERM 1, `/active-term` returns `UPCOMING` with
   `upcomingTerm = TERM 1`.
4. Companions show the new year and the upcoming term schedule.
5. Companions keep term-scoped writes locked.
6. When TERM 1 starts, `/active-term` returns `ACTIVE` with `activeTerm = T1`.
7. Companions unlock term-scoped writes and re-fetch the effective date.

## Compatibility

- Additive fields only. Existing consumers continue to read `activeTerm`.
- `activeTerm: null` remains during the gap. `termState` explains why.
- ATLAS, AIMS, and SMART should adopt `termState`, `currentDate`,
  `currentDateTime`, and `timeSource`.
- If a consumer sees an unknown `termState`, treat term-scoped writes as locked.

## Typed failures

Errors use `{ "error": { "code": "...", "message": "..." } }` and a non-200
status. Consumers must fail closed and may retain only a previously verified
exact-year cache as degraded read-only context.

| Code | Meaning |
| --- | --- |
| `SCHOOL_YEAR_ID_INVALID` | Query value is not one canonical positive base-10 integer |
| `ACTIVE_SCHOOL_YEAR_UNINITIALIZED` | EnrollPro has no initialized active year |
| `ACTIVE_SCHOOL_YEAR_CONFLICT` | The settings pointer and active rows disagree |
| `SCHOOL_SETTINGS_UNAVAILABLE` | The authoritative school settings row is missing |
| `SCHOOL_YEAR_NOT_FOUND` | The requested year does not exist |
| `TERM_FORMAT_UNSUPPORTED` | Format is not `TRIMESTER` or `QUARTERS` |
| `TERM_ENTRY_INVALID` | A required label or date is absent |
| `TERM_DATE_RANGE_INVALID` | A term starts after it ends or contains an invalid date |
| `TERM_ORDER_INVALID` | Terms overlap or are not chronologically ordered |
| `ACTIVE_TERM_UNRESOLVED` | No single term contains the current Manila date |
| `HISTORICAL_ACTIVE_TERM_UNAVAILABLE` | Active-term resolution was requested for a historical year |

There is no fallback to `T1`.

## Verification checklist

### Date and time

- [ ] No companion code reads its own server clock for term logic.
- [ ] `currentDateTime` is read from `/api/integration/v1/active-term`, or
      `currentSystemDate` from `/api/settings/public` before a term call.
- [ ] Time Machine dates propagate without a companion restart.
- [ ] `x-mock-date` is never sent by a companion.
- [ ] `Asia/Manila` conversion is applied before date comparison.

### Term state

- [ ] Rollover gap returns `activeTerm: null` without a 500.
- [ ] Companion UI shows "Term not yet active" instead of TERM 1.
- [ ] SMART/AIMS block term-scoped writes while no term is active.
- [ ] ATLAS blocks term-scoped loads while no term is active.
- [ ] Published prior-term data stays readable.
- [ ] `UPCOMING` response includes TERM 1 dates and `daysUntilStart`.
- [ ] Unknown `termState` fails closed.
