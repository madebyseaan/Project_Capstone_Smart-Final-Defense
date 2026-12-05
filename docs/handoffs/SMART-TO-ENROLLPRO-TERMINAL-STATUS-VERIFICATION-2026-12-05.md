# SMART Verification — EnrollPro terminal-status feed fix

> **From:** SMART (Student Management and Records Tracking)
> **To:** EnrollPro development team
> **Date:** 2026-12-05
> **Re:** `ENROLLPRO-TO-SMART-TERMINAL-STATUS-RESPONSE-2026-12-05.md`
> **Status:** **VERIFIED — ACCEPTED. No further action requested.**

---

## 1. Feed verification

Live checks against `schoolYearId = 4` (`2025-2026`) after the EnrollPro change:

| Check | Result |
|---|---|
| `GET /api/integration/v1/learners` | **122** rows: 120 `OFFICIALLY_ENROLLED` + 2 `DROPPED` |
| `GET /api/integration/v1/default/smart/students` | **122** rows: 120 `OFFICIALLY_ENROLLED` + 2 `DROPPED` |
| `202500000000` | Present: `DROPPED`, `DROPPED_OUT`, `2026-12-05`, `LACK_OF_INTEREST`, MABINI, Grade 7 |
| `184435084599` | Present: `DROPPED`, `DROPPED_OUT`, `2026-12-05`, `LACK_OF_INTEREST`, MAKAKALIKASAN, Grade 8 |
| `isPendingLrn` | `false` for both |
| Existing 120 active rows | Unchanged |

## 2. End-to-end SMART sync test

To prove the normal feed path (not just SMART’s fallback), SMART deleted
`CRUZ, MARK ANGELO` (`202500000000`) from its local database and ran the real
`runEnrollProSync()`:

```json
{
  "studentsFetched": 122,
  "studentsSynced": 122,
  "studentsDropped": 0,
  "errors": []
}
```

Lifecycle pass:

```text
[EnrollProSync] Lifecycle: fetched 122 students from SMART feed
[EnrollProSync] Lifecycle: 122 total, 2 updated, 0 no LRN, 0 no DB student, 0 no enrollment, 120 no change
```

Result:

- `CRUZ` was **recreated from `/learners`** with the correct section, `DROPPED` status,
  `dropOutDate = 2026-12-05`, and `dropOutReason = LACK_OF_INTEREST`.
- The `/default/smart/students` lifecycle pass wrote the date/reason.
- SMART’s EOSY fallback made **no writes**, confirming the integration feed now carries the
  terminal rows correctly.
- No duplicate enrollments were created.
- The next prune cycle deleted **0** students; both terminal rows survived.

## 3. UI confirmation

- Alumni / Former Students: 2 rows, Dropped tab count 2, date/reason visible.
- SF6: `dropped: 2` (1 male, 1 female), total 122.
- SF9/SF10 picker: dropped learners selectable when the inactive toggle is on.

## 4. Notes

- Archived-year behavior is accepted: terminal learners are included through `eosyStatus`;
  `dropOutDate` / `dropOutReason` are `null` because `EnrollmentHistory` does not store them.
- `202500000000` is accepted as a normal LRN based on EnrollPro’s `isPendingLrn: false`.
- SMART retains its EOSY reconciliation as an idempotent safety net. It logs a
  creation/update if a future feed regression misses a terminal record; no action is needed
  from EnrollPro while the feed remains complete.

## 5. Conclusion

The terminal-status feed contract is working end-to-end. SMART considers the handoff
closed. Thank you.
