/**
 * scheduleDiff — compare the teacher's SAVED schedule (ScheduleEntry rows)
 * against the ATLAS proposed (draft) payload so the proposed view can label
 * New / Moved / Removed rows.
 *
 * Matching keys, best first:
 *   1. SMART `Subject.id` + `Section.id` (draft smart ids come from the
 *      AtlasCrosswalk, saved ids from the ScheduleEntry relations).
 *   2. Human labels (`subjectLabel`/`sectionLabel` vs `subject.name`/`section.name`)
 *      when the crosswalk could not resolve a SMART id.
 *
 * Within one class identity, an equal `day + startTime` is unchanged; a
 * different slot is a move. A saved class with no proposed counterpart was
 * removed by the proposal. This is view-only logic — nothing is persisted.
 */
import type { DraftScheduleEntryDto, ScheduleEntryDto } from "@/lib/api";

export type ProposedChange = "new" | "moved" | "unchanged";

export interface ProposedRow {
  entry: DraftScheduleEntryDto;
  change: ProposedChange;
  /** Saved slot this row replaces (moved rows only). */
  from: { day: string; startTime: string; endTime: string } | null;
}

export interface ScheduleDiff {
  rows: ProposedRow[];
  removed: ScheduleEntryDto[];
  counts: { new: number; moved: number; removed: number };
}

function normalize(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function timeOf(value: string): string {
  return value.slice(0, 5);
}

function draftKey(entry: DraftScheduleEntryDto): string {
  const subject = entry.subjectSmartId
    ? `id:${entry.subjectSmartId}`
    : `name:${normalize(entry.subjectLabel)}`;
  const section = entry.sectionSmartId
    ? `id:${entry.sectionSmartId}`
    : `name:${normalize(entry.sectionLabel)}`;
  return `${subject}|${section}`;
}

function savedKey(entry: ScheduleEntryDto): string {
  const subject = entry.subject.id
    ? `id:${entry.subject.id}`
    : `name:${normalize(entry.subject.name)}`;
  const section = entry.section.id
    ? `id:${entry.section.id}`
    : `name:${normalize(entry.section.name)}`;
  return `${subject}|${section}`;
}

function sameSlot(entry: ScheduleEntryDto, draft: DraftScheduleEntryDto): boolean {
  return (
    entry.day.toUpperCase() === draft.day.toUpperCase() &&
    timeOf(entry.startTime) === timeOf(draft.startTime)
  );
}

interface Candidate {
  entry: ScheduleEntryDto;
  used: boolean;
}

export function buildScheduleDiff(
  draftEntries: DraftScheduleEntryDto[],
  savedEntries: ScheduleEntryDto[],
): ScheduleDiff {
  const savedByClass = new Map<string, Candidate[]>();
  for (const entry of savedEntries) {
    const key = savedKey(entry);
    const list = savedByClass.get(key) ?? [];
    list.push({ entry, used: false });
    savedByClass.set(key, list);
  }

  const rows: ProposedRow[] = [];
  const counts = { new: 0, moved: 0, removed: 0 };

  // Pass 1: claim exact slot matches first, so a moved row never steals the
  // saved slot that another proposed row still occupies exactly (row order in
  // the ATLAS payload is not guaranteed).
  const exactMatches = draftEntries.map((draft) => {
    const candidates = savedByClass.get(draftKey(draft)) ?? [];
    const exact = candidates.find((candidate) => !candidate.used && sameSlot(candidate.entry, draft)) ?? null;
    if (exact) exact.used = true;
    return exact;
  });

  // Pass 2: unmatched proposed rows either moved an existing class or are new.
  draftEntries.forEach((draft, index) => {
    const exact = exactMatches[index];
    if (exact) {
      rows.push({ entry: draft, change: "unchanged", from: null });
      return;
    }

    const candidates = savedByClass.get(draftKey(draft)) ?? [];
    const movable = candidates.find((candidate) => !candidate.used);
    if (movable) {
      movable.used = true;
      rows.push({
        entry: draft,
        change: "moved",
        from: {
          day: movable.entry.day,
          startTime: movable.entry.startTime,
          endTime: movable.entry.endTime,
        },
      });
      counts.moved += 1;
      return;
    }

    rows.push({ entry: draft, change: "new", from: null });
    counts.new += 1;
  });

  const removed: ScheduleEntryDto[] = [];
  for (const candidates of savedByClass.values()) {
    for (const candidate of candidates) {
      if (!candidate.used) removed.push(candidate.entry);
    }
  }
  counts.removed = removed.length;

  return { rows, removed, counts };
}
