/**
 * ScheduleTimetable — the single weekly-grid card used by both the SAVED and
 * PROPOSED views. The only difference is the header badge (Published / Draft),
 * the proposal banner, and per-cell New / Moved markers computed by scheduleDiff.
 */
import type { ReactNode } from "react";
import { CalendarDays, Clock, Coffee, MapPin, Sun, UtensilsCrossed } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { useTheme } from "@/contexts/ThemeContext";
import type {
  ScheduleEntryDto,
  ScheduleShiftWindow,
  ScheduleSpecialEvent,
  ScheduleTimeSlot,
} from "@/lib/api";
import {
  DAYS,
  DAY_SHORT,
  formatSectionLabel,
  formatTime12h,
  getGradeColors,
  getTimeSlots,
  roomDisplay,
  shortenSubject,
  stripGradeSuffix,
} from "./ScheduleShared";

export interface TimetableEntryMeta {
  change: "new" | "moved";
  /** e.g. "Monday 7:30 AM" for a moved class. */
  previousSlot?: string;
}

interface ScheduleTimetableProps {
  entries: ScheduleEntryDto[];
  meta?: Map<string, TimetableEntryMeta>;
  specialEvents?: ScheduleSpecialEvent[];
  timeSlots?: ScheduleTimeSlot[];
  shiftWindows?: ScheduleShiftWindow[];
  badge: "published" | "draft";
  termLabel?: string;
  banner?: ReactNode;
  footer?: ReactNode;
  empty?: ReactNode;
}

const CARD = "overflow-hidden rounded-2xl border border-border bg-card shadow-sm";

function ChangeChip({ change }: { change: TimetableEntryMeta["change"] }) {
  return (
    <span
      className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${
        change === "new"
          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300"
          : "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"
      }`}
    >
      {change === "new" ? "New" : "Moved"}
    </span>
  );
}

export default function ScheduleTimetable({
  entries,
  meta,
  specialEvents = [],
  timeSlots = [],
  shiftWindows = [],
  badge,
  termLabel,
  banner,
  footer,
  empty,
}: ScheduleTimetableProps) {
  const { colors } = useTheme();
  const todayKey = new Date().getDay();
  const today = ["", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "", ""][todayKey] ?? "";
  const slots = getTimeSlots(entries, specialEvents, timeSlots, shiftWindows);

  return (
    <Card className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 lg:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
            <CalendarDays className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-foreground">Weekly Timetable</h2>
              {badge === "draft" ? (
                <Badge
                  variant="secondary"
                  className="rounded-full border-0 bg-amber-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"
                >
                  Draft
                </Badge>
              ) : (
                <Badge
                  variant="secondary"
                  className="rounded-full border-0 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary"
                >
                  Published
                </Badge>
              )}
              {termLabel && <span className="text-xs font-medium text-muted-foreground">{termLabel}</span>}
            </div>
          </div>
        </div>
      </div>

      {banner}

      {slots.length === 0 ? (
        <CardContent className="p-8">
          {empty ?? <p className="text-sm text-muted-foreground">No classes for this term.</p>}
        </CardContent>
      ) : (
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px]">
              <thead>
                <tr className="border-b border-border" style={{ backgroundColor: `${colors.primary}08` }}>
                  <th className="sticky left-0 z-20 w-[84px] bg-card px-3 py-5 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground lg:w-[120px] lg:px-4">
                    Time
                  </th>
                  {DAYS.map((day) => {
                    const isToday = day === today;
                    return (
                      <th key={day} className={`px-3 py-5 text-center ${isToday ? "bg-primary/5" : ""}`}>
                        <div className="flex flex-col items-center gap-1.5">
                          <span className={`text-xs font-bold uppercase tracking-widest ${isToday ? "text-primary" : "text-muted-foreground"}`}>
                            {DAY_SHORT[day]}
                          </span>
                          {isToday && (
                            <span
                              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white"
                              style={{ backgroundColor: colors.primary }}
                            >
                              Today
                            </span>
                          )}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {slots.map((slot, idx) => {
                  if (slot.type === "break") {
                    const BreakIcon = slot.breakType === "lunch" ? UtensilsCrossed : slot.breakType === "recess" ? Coffee : Sun;
                    const tone = slot.breakType === "lunch" ? "orange" : slot.breakType === "recess" ? "amber" : "slate";
                    return (
                      <tr key={`break-${idx}`} className="border-y border-dashed border-border">
                        <td className="sticky left-0 z-10 whitespace-nowrap border-r border-border bg-card px-3 py-3 align-middle lg:px-4">
                          <div className="flex items-center gap-2.5">
                            <div className={`hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg lg:flex ${tone === "orange" ? "bg-orange-50" : tone === "amber" ? "bg-amber-50" : "bg-muted"}`}>
                              <BreakIcon className={`h-4 w-4 ${tone === "orange" ? "text-orange-400" : tone === "amber" ? "text-amber-500" : "text-muted-foreground"}`} />
                            </div>
                            <div className="leading-none">
                              <p className="whitespace-nowrap text-sm font-bold text-muted-foreground">{formatTime12h(slot.start)}</p>
                              <p className="mt-1 whitespace-nowrap text-[11px] font-semibold text-muted-foreground">{formatTime12h(slot.end)}</p>
                            </div>
                          </div>
                        </td>
                        {DAYS.map((day) => {
                          const applies = slot.days.length === 0 || slot.days.includes(day);
                          if (!applies) {
                            return (
                              <td key={day} className="px-2 py-2 align-middle">
                                <div className={`min-h-[88px] rounded-2xl ${day === today ? "bg-primary/[0.03]" : "bg-muted/40"}`} />
                              </td>
                            );
                          }
                          return (
                            <td key={day} className="px-2 py-2 align-middle">
                              <div className={`flex min-h-[88px] flex-col items-center justify-center gap-1 rounded-2xl border border-dashed ${
                                tone === "orange"
                                  ? "border-orange-200/60 bg-orange-50/30"
                                  : tone === "amber"
                                    ? "border-amber-200/60 bg-amber-50/30"
                                    : "border-border bg-muted/30"
                              }`}>
                                <BreakIcon className={`h-4 w-4 ${tone === "orange" ? "text-orange-300" : tone === "amber" ? "text-amber-400" : "text-muted-foreground"}`} />
                                <span className={`text-[10px] font-bold uppercase tracking-wider ${tone === "orange" ? "text-orange-400" : tone === "amber" ? "text-amber-400" : "text-muted-foreground"}`}>
                                  {slot.eventName}
                                </span>
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  }

                  return (
                    <tr key={idx} className="group transition-colors hover:bg-muted/40">
                      <td className="sticky left-0 z-10 whitespace-nowrap border-r border-border bg-card px-3 py-4 align-middle lg:px-4">
                        <div className="flex items-center gap-2.5">
                          <div className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted lg:flex">
                            <Clock className="h-4 w-4 text-muted-foreground" />
                          </div>
                          <div className="leading-none">
                            <p className="whitespace-nowrap text-sm font-bold text-foreground">{formatTime12h(slot.start)}</p>
                            <p className="mt-1 whitespace-nowrap text-[11px] font-semibold text-muted-foreground">{formatTime12h(slot.end)}</p>
                          </div>
                        </div>
                      </td>
                      {DAYS.map((day) => {
                        const entry = slot.entries[day];
                        if (!entry) {
                          return (
                            <td key={day} className="px-2 py-2 align-middle">
                              <div className={`min-h-[88px] rounded-2xl ${day === today ? "bg-primary/[0.03]" : "bg-muted/40"}`} />
                            </td>
                          );
                        }

                        const gc = getGradeColors(entry.section.gradeLevel);
                        const change = meta?.get(entry.id);
                        return (
                          <td key={day} className="px-2 py-2 align-top">
                            <div
                              className={`flex h-[88px] flex-col justify-between rounded-2xl border p-3 transition-all hover:-translate-y-0.5 hover:shadow-md ${gc.cell}`}
                              title={change?.previousSlot ? `Moved from ${change.previousSlot}` : undefined}
                            >
                              <div>
                                <div className="flex items-start justify-between gap-1">
                                  <p className={`line-clamp-1 text-[13px] font-bold leading-tight ${gc.text}`} title={entry.subject.name}>
                                    {shortenSubject(stripGradeSuffix(entry.subject.name))}
                                  </p>
                                  {change && <ChangeChip change={change.change} />}
                                </div>
                                <p
                                  className="mt-0.5 line-clamp-1 text-[11px] font-bold text-muted-foreground"
                                  title={
                                    entry.section.gradeLevel
                                      ? formatSectionLabel(entry.section.gradeLevel, entry.section.name)
                                      : entry.section.name
                                  }
                                >
                                  {entry.section.gradeLevel
                                    ? formatSectionLabel(entry.section.gradeLevel, entry.section.name)
                                    : entry.section.name}
                                </p>
                              </div>
                              <div className="flex items-center gap-1">
                                {roomDisplay(entry) ? (
                                  <>
                                    <MapPin className="h-3 w-3 shrink-0 text-muted-foreground" />
                                    <span className="whitespace-nowrap text-[11px] font-bold text-muted-foreground" title={roomDisplay(entry)!.title}>
                                      {roomDisplay(entry)!.text}
                                    </span>
                                  </>
                                ) : (
                                  <span className="text-[11px] text-muted-foreground">&nbsp;</span>
                                )}
                              </div>
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      )}

      {footer && <div className="border-t border-border px-4 py-3 lg:px-5">{footer}</div>}
    </Card>
  );
}
