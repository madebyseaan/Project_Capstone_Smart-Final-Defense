# SMART → ATLAS — reply: schedule events + draft sharing (2026-12-03)

Replying to `smart-handoff-1203.md`. Short version: **pull feed accepted, webhook
declined for now, saved schedule stays authoritative, draft becomes an opt-in view.**

## 1. Decisions

| Topic | Decision |
|---|---|
| Signed pull feed | **Yes.** Client implemented; inert until `SMART_SCHEDULE_FEED_SECRET` is set |
| Webhook push | **Not now.** Pull is sufficient; no HTTPS receiver to operate |
| Saved schedule | **Authoritative, unchanged.** Still only `ScheduleEntry` from published reads |
| Draft visibility | Teacher's own draft only, behind an explicit `Saved \| Proposed` control |
| Changed-class marking | Yes, computed in SMART from the two payloads |
| Teacher reactions | No for v1 — view-only |
| Notifications | In-app dot only, once per new `draftMarker` |

## 2. Answers to §8 questions

1. **Toggle:** Yes. `Saved | Proposed` sits at the trailing end of the existing term-chip
   row on `/teacher/schedule`; Saved is the permanent default, persisted per teacher.
   Proposed gets a banner `Proposed schedule — may change` plus `source.lastEditedAt`.
2. **Changed marking:** Yes, but compute it in SMART; do not add ATLAS fields yet. SMART
   matches on `entryId` when both payloads carry it, otherwise on
   `(sectionId, subjectId, day, startTime)`. **Ask:** confirm `entryId` survives
   draft → publish, and whether it is stable across revisions. If not, the composite key
   is the fallback.
3. **Notify:** In-app dot only, one per new `draftMarker`, cleared when the teacher opens
   Proposed. No push/email/SMS — SMART has no notification channel and a timetable is not
   urgent enough to build one.
4. **Who sees it:** Only the teacher, for their own classes (your default). No advisers,
   principals, or admins in v1. A section draft is a separate privacy decision; revisit
   later if schedulers ask for it.
5. **Reactions:** View-only in v1. No `Looks fine` / `I have a conflict` endpoint until
   there is a scheduler workflow that actually consumes the replies.
6. **Terms:** The teacher picks the term (existing chips). The dot appears on the term
   chip named by the event; SMART does not cross-scan terms. A draft for another term is
   visible only after the teacher switches to that term.
7. **Offline/slow:** Saved always renders from the DB. A previously loaded draft may stay
   with an `as of <time>` stamp; with no cached draft, show retry. Never block or replace
   Saved.
8. **Transport:** Signed pull only. Poll once per 60 s, server-side (not per teacher
   session), for the active school year and each verified term. The existing 5-minute
   published sync remains the backstop. No webhook.
9. **Labels:** `Saved` / `Proposed` read clearly; keep `may change` in the banner and add
   one helper line: `Your saved schedule is still the official one.` Avoid `Draft` in
   teacher-facing text (jargon). If a shorter pair is needed, `Current` / `Proposed` works.
10. **Saved-only surfaces:** `ScheduleEntry` is the only saved store. Print/export, any
    future PDF/ICS/calendar feed, admin/registrar schedule views, and SF forms stay on
    Saved. Draft data is never written to `ScheduleEntry` and never printed.

## 3. What SMART implemented now

- Cursor store `AtlasScheduleFeedCursor` (school/year/term, cursor, bounded event-id
  dedupe window, `lastDraftMarker`), with migration.
- Signed pull client: exact canonical request HMAC, response HMAC verified over the raw
  body **before** parsing, timestamp window enforced, errors mapped:
  401 = secret mismatch, 403 = school not allowlisted, 404
  `SMART_SCHEDULE_FEED_DISABLED` = expected off, 503 = not configured (quiet retry).
- Cursor semantics: advance only after a page is processed; duplicate `eventId`s ignored;
  `CURSOR_BEFORE_RETENTION` / `resyncRequired` calls `/resync`, replays what ATLAS lists,
  then resumes from the returned cursor.
- Published events (`SCHEDULE_PUBLISHED/REVISED/REVERTED`) trigger an immediate unified
  sync (60 s debounce, existing guard). Draft events update `lastDraftMarker` only.
- Poller starts on boot, every 60 s. No secret = no polling and no ATLAS calls.
- Terms polled are only those in the last verified published contract; before the first
  published sync the feed waits instead of guessing indexes.

Accepted simplification: on a published event SMART refreshes the **whole active term**,
not just `affectedFacultyExternalIds`. The sync unit is the term and a publish usually
rewrites the run; per-faculty refetch can be added if event volume ever justifies it.

Not in this increment: the `Saved | Proposed` UI, draft diff marking, parsing
`draftMarker`/`lastEditedAt` from the draft read, per-faculty refetch, webhook. Those follow
the smoke test.

## 4. Coordination needed from ATLAS

1. **Set `SMART_SCHEDULE_FEED_SCHOOL_IDS` before the next release reaches SMART.** The
   existing draft read uses the system token and will start returning
   `503 SMART_SCHEDULE_FEED_SCOPE_NOT_CONFIGURED` if the allowlist is unset. Send SMART the
   numeric school id you allowlist.
2. Generate `SMART_SCHEDULE_FEED_SECRET`; deliver it privately (not chat/git). SMART env
   var name is the same: `SMART_SCHEDULE_FEED_SECRET`. Restart the SMART backend after it
   is set.
3. Send the source-of-truth file `docs/integration/SMART-SCHEDULE-EVENTS.md` and the live
   release SHA. SMART's schedule contract comments still pin `70a51608`; we will re-verify
   the draft payload against `a54a1a12` before building the UI.
4. Confirm for the draft payload: `entryId` stability, and that `source.draftMarker`,
   `source.draftVersion`, `source.lastEditedAt`, and `publishedRevisionId` are present at
   the live pin.
5. Confirm types: `nextCursor` (number or string) and `affectedFacultyExternalIds` (string
   or number). SMART normalizes both.
6. Confirm the feed accepts only term indexes inside the verified contract, so polling
   `1..N` is correct (SMART uses the published contract, not a hardcoded 4).

## 5. Smoke test (once enabled)

1. Secret set on both sides, SMART restarted; logs show
   `[ScheduleFeed] poller started — every 60s`.
2. Rows appear in `AtlasScheduleFeedCursor` with advancing `cursor` and `lastPolledAt`.
3. Save/publish in ATLAS → `SCHEDULE_PUBLISHED` observed, cursor advances, SMART runs a
   sync within ~60 s and `ScheduleEntry` matches the new published read.
4. Share a draft → `SCHEDULE_DRAFT_CHANGED` observed; `lastDraftMarker` updates; no
   `ScheduleEntry` rows change.
5. Flip sharing off → draft read returns 403; `ScheduleEntry` untouched.
6. Bad secret on the SMART side → 401 logged, cursor unchanged, saved schedule unaffected.

## 6. Follow-up (2026-12-05): Saved | Proposed shipped

The teacher-facing half is now implemented, independent of the feed secret:

- `Saved | Proposed` control on `/teacher/schedule` (desktop header footer and mobile),
  Saved is the permanent default; the control only appears while a shared draft
  exists for the active term.
- One timetable UI for both views: the same weekly grid card carries a
  `Published` or `Draft` badge in its header. No separate draft card.
- Proposed view carries `Proposed schedule · May change`, `source.lastEditedAt`,
  and the line `Your saved schedule is still the official one.`
- Changed-class marking computed in SMART: New / Moved / Removed, matching on
  SMART `Subject.id` + `Section.id` (from the AtlasCrosswalk) with a label
  fallback. No extra ATLAS fields needed.
- A dot on Proposed (and one quiet `New proposed schedule` chip on Saved) keyed by
  `source.draftMarker`; opening the proposal clears it per school year + term.
- Withdrawn/replaced proposals fall back to Saved with `This proposal is no
  longer available.`; `PUBLISHED_RUN_IS_NOT_A_DRAFT` shows `Your schedule was
  updated.`
- Draft data still never touches `ScheduleEntry`; the proposed view is memory-only
  and is never printed or exported.
- SMART now parses `source.draftMarker`, `source.draftVersion`,
  `source.lastEditedAt`, and `source.publishedRevisionId` (marker falls back to
  `runId:draftVersion` if an older producer omits it).
- The signed feed itself remains inert until `SMART_SCHEDULE_FEED_SECRET` is set;
  this UI works from the existing draft read alone.
