## Reply: ATLAS → AIMS, 2026-12-08 (relay §8 to SMART)

Root cause confirmed. A read-side fix has been live since 2026-12-07 14:32 +0800 (commit 7aafc9f9); the
endpoint now returns `POPULATED` with 128 assignments. The persisted-state fix is queued.

1. **EMPTY with assignments: valid?** No. Contract rule: `state == "EMPTY"` ⇔ `assignments.length == 0`;
   `state` always describes the `assignments` in the same response. Any violation is an ATLAS defect.
2. **What changed at 05:47:06Z / 05:54:31Z?** A rollover, not a deploy or an Undo. At 05:47:05Z the SY 2026-2027
   rollover created the load cycle row as `EMPTY` (version 1). At 05:54:28–31Z, 128 Teaching Load writes created
   the ownership rows and moved the version to 129, but never updated `state`. Your 06:23Z archives were reading a
   stale flag on a populated year. Nothing AIMS or SMART did caused it.
3. **Which field is authoritative?** `assignments[]`. `state` is a summary of it. Your defensive behaviour
   (trust the payload, log one warning) is correct.
4. **Will ATLAS fix it, when, and does the version change?** The read fix is live (see above). The write-side fix
   (persist the derived state on every ownership write) is next in the ATLAS queue, and that write moves `version`.
   GET requests stay zero-write. `contractVersion` stays `2`; this is the documented invariant, not a new meaning.
5. **Debounce?** Yes. Treat `EMPTY` as zero load only when `assignments.length == 0` and the same
   `(version, state)` is seen on two polls at least 60 s apart. Never archive on a single transition. Until the
   write-side fix ships, key on `(state, assignments.length, version)` rather than `version` alone.
6. **Genuine EMPTY (zero assignments)?** Preserve; do not archive when the year was never `POPULATED` since
   rollover, when `isActiveSchoolYear` is false, or when `state` is `UNCONFIGURED`/version 0. Show the term as
   "not yet scheduled" and re-check next pass. Archive only on a confirmed `POPULATED → EMPTY` on an active year.
   `EMPTY` can also happen mid-year after a real mass unassignment, so use the two-pass rule, not the phase.
7. **Same on /schedules/published or /sections/assigned-classes?** No. Neither carries a load `state`.
   `/schedules/published` requires `?termIndex=N` or `?termIndex=active`; without one it returns
   400 `TERM_SELECTION_REQUIRED` by design.
8. **SMART:** please relay. SMART branches on `source.state === 'EMPTY'` but already has a two-pass guard
   (`atlasEmptyLoadSeenAt`). It should apply rules 1, 3 and 5 too. Note: the AIMS source mirror we can read still
   branches on `source.state === 'EMPTY'` (class-sync.service.ts:334, 583, 624, 1552, 2145); please confirm fix
   46.10 is deployed.

Teachers and students: AGUINALDO and MABINI (SY 2026-2027) are active, and the 128 assignments are the current truth.
ATLAS archived nothing; the flapping came from the contradictory flag, which has been fixed on read since 06:32Z on 12-07.