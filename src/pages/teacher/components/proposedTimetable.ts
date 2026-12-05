/**
 * proposedTimetable — map ATLAS draft rows onto the same `ScheduleEntryDto`
 * shape the published grid renders, so Saved and Proposed use one timetable UI.
 * Only display data is synthesized; nothing is persisted.
 */
import type { DraftScheduleEntryDto, ScheduleEntryDto } from "@/lib/api";

function inferGradeLevel(label: string | null | undefined): string {
  const match = /(?:grade\s*)?(7|8|9|10)/i.exec(label ?? "");
  return match ? `GRADE_${match[1]}` : "";
}

function entryId(entry: DraftScheduleEntryDto): string {
  return (
    entry.entryId ??
    `${entry.subjectId ?? "s"}-${entry.sectionId ?? "x"}-${entry.day}-${entry.startTime}`
  );
}

/** Saved counterpart for grade/program metadata the draft payload lacks. */
function findSavedCounterpart(
  entry: DraftScheduleEntryDto,
  savedEntries: ScheduleEntryDto[],
): ScheduleEntryDto | undefined {
  if (entry.sectionSmartId) {
    const byId = savedEntries.find((saved) => saved.section.id === entry.sectionSmartId);
    if (byId) return byId;
  }
  const sectionName = (entry.sectionLabel ?? "").trim().toLowerCase();
  if (!sectionName) return undefined;
  return savedEntries.find((saved) => saved.section.name.trim().toLowerCase() === sectionName);
}

export function toTimetableEntry(
  entry: DraftScheduleEntryDto,
  savedEntries: ScheduleEntryDto[],
): ScheduleEntryDto {
  const saved = findSavedCounterpart(entry, savedEntries);
  const sectionName = entry.sectionLabel ?? `Section #${entry.sectionId ?? "?"}`;

  return {
    id: entryId(entry),
    day: entry.day.toUpperCase(),
    startTime: entry.startTime,
    endTime: entry.endTime,
    roomId: entry.roomId,
    termIndex: entry.termIndex,
    roomLabel: entry.roomLabel,
    roomBuilding: null,
    subject: {
      id: entry.subjectSmartId ?? "",
      code: "",
      name: entry.subjectLabel ?? `Subject #${entry.subjectId ?? "?"}`,
    },
    section: {
      id: entry.sectionSmartId ?? "",
      name: sectionName,
      gradeLevel:
        entry.sectionGradeLevel ??
        saved?.section.gradeLevel ??
        inferGradeLevel(sectionName),
      program: saved?.section.program ?? "",
    },
  };
}
