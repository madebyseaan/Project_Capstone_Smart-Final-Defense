/**
 * proposedTimetable — map proposed (draft) rows onto the same `ScheduleEntryDto`
 * shape the published grid/mobile components already render, so both views use
 * one timetable UI. Only display data is synthesized; nothing is persisted.
 */
import type { ScheduleEntryDto } from "@/lib/api";
import type { ProposedRow } from "./scheduleDiff";

function inferGradeLevel(label: string | null | undefined): string {
  const match = /(?:grade\s*)?(7|8|9|10)/i.exec(label ?? "");
  return match ? `GRADE_${match[1]}` : "";
}

export function proposedEntryId(row: ProposedRow): string {
  return (
    row.entry.entryId ??
    `${row.entry.subjectId ?? "s"}-${row.entry.sectionId ?? "x"}-${row.entry.day}-${row.entry.startTime}`
  );
}

/** Saved counterpart for grade/program metadata the draft payload lacks. */
function findSavedCounterpart(
  row: ProposedRow,
  savedEntries: ScheduleEntryDto[],
): ScheduleEntryDto | undefined {
  if (row.entry.sectionSmartId) {
    const byId = savedEntries.find((entry) => entry.section.id === row.entry.sectionSmartId);
    if (byId) return byId;
  }
  const sectionName = (row.entry.sectionLabel ?? "").trim().toLowerCase();
  if (!sectionName) return undefined;
  return savedEntries.find((entry) => entry.section.name.trim().toLowerCase() === sectionName);
}

export function toTimetableEntry(
  row: ProposedRow,
  savedEntries: ScheduleEntryDto[],
): ScheduleEntryDto {
  const saved = findSavedCounterpart(row, savedEntries);
  const sectionName = row.entry.sectionLabel ?? `Section #${row.entry.sectionId ?? "?"}`;

  return {
    id: proposedEntryId(row),
    day: row.entry.day.toUpperCase(),
    startTime: row.entry.startTime,
    endTime: row.entry.endTime,
    roomId: row.entry.roomId,
    termIndex: row.entry.termIndex,
    roomLabel: row.entry.roomLabel,
    roomBuilding: null,
    subject: {
      id: row.entry.subjectSmartId ?? "",
      code: "",
      name: row.entry.subjectLabel ?? `Subject #${row.entry.subjectId ?? "?"}`,
    },
    section: {
      id: row.entry.sectionSmartId ?? "",
      name: sectionName,
      gradeLevel:
        row.entry.sectionGradeLevel ??
        saved?.section.gradeLevel ??
        inferGradeLevel(sectionName),
      program: saved?.section.program ?? "",
    },
  };
}
