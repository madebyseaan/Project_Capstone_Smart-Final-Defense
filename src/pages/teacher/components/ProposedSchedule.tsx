/**
 * ProposedSchedule — the teacher's opt-in view of a shared ATLAS draft.
 *
 * This is never the official schedule: the saved timetable stays authoritative
 * and is the only thing printed/exported. Rows are marked New / Moved against
 * Saved (computed locally by scheduleDiff), and saved classes the proposal
 * drops are listed as Removed.
 */
import { useMemo } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  CalendarX2,
  CheckCircle2,
  Clock,
  FileClock,
  MapPin,
  RefreshCw,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { DraftScheduleResponse, ScheduleEntryDto } from "@/lib/api";
import { buildScheduleDiff, type ProposedChange } from "./scheduleDiff";
import { DAYS, DAY_LABELS, formatTime12h } from "./ScheduleShared";
import type { DraftScheduleError } from "./useDraftSchedule";

interface ProposedScheduleProps {
  data: DraftScheduleResponse | null;
  savedEntries: ScheduleEntryDto[];
  termLabel: string;
  loading: boolean;
  error: DraftScheduleError | null;
  lastLoadedAt: Date | null;
  onRefresh: () => void;
}

function describeError(error: DraftScheduleError): { title: string; description: string } {
  const code = error.code.toUpperCase();
  if (code === "DRAFT_SHARING_DISABLED") {
    return {
      title: "The proposal was withdrawn",
      description: "Your scheduler turned off sharing. Your saved schedule is unchanged.",
    };
  }
  if (code === "DRAFT_RUN_NOT_FOUND") {
    return {
      title: "This proposal is no longer available",
      description: "It may have been replaced or published. Your saved schedule is unchanged.",
    };
  }
  if (["TERM_INDEX_REQUIRED", "INVALID_TERM_INDEX", "TERM_INDEX_OUTSIDE_CONTRACT"].includes(code)) {
    return {
      title: "No proposal for this term",
      description: "There is no shared proposal for the term you selected.",
    };
  }
  if (code === "NETWORK_ERROR" || code === "UNKNOWN" || (error.status != null && error.status >= 500)) {
    return {
      title: "Couldn't refresh the proposal",
      description: "The timetable service is unavailable right now. Your saved schedule is unaffected.",
    };
  }
  return {
    title: "Couldn't load the proposal",
    description: "Something went wrong while loading the proposed schedule. Please try again.",
  };
}

function ChangeBadge({ change }: { change: ProposedChange }) {
  if (change === "unchanged") return null;
  if (change === "new") {
    return (
      <Badge variant="secondary" className="rounded-full border-0 bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-800">
        New
      </Badge>
    );
  }
  return (
    <Badge variant="secondary" className="rounded-full border-0 bg-amber-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800">
      Moved
    </Badge>
  );
}

export default function ProposedSchedule({
  data,
  savedEntries,
  termLabel,
  loading,
  error,
  lastLoadedAt,
  onRefresh,
}: ProposedScheduleProps) {
  const shared = data?.status === "shared" ? data : null;

  const diff = useMemo(
    () => (shared ? buildScheduleDiff(shared.entries, savedEntries) : null),
    [shared, savedEntries],
  );

  const days = useMemo(() => {
    if (!diff) return [];
    const grouped = new Map<string, typeof diff.rows>();
    for (const row of diff.rows) {
      const day = row.entry.day.toUpperCase();
      const rows = grouped.get(day) ?? [];
      rows.push(row);
      grouped.set(day, rows);
    }
    return [...grouped.entries()]
      .sort(([a], [b]) => DAYS.indexOf(a as (typeof DAYS)[number]) - DAYS.indexOf(b as (typeof DAYS)[number]))
      .map(([day, rows]) => ({
        day,
        rows: [...rows].sort((a, b) => a.entry.startTime.localeCompare(b.entry.startTime)),
      }));
  }, [diff]);

  if (!shared) {
    const friendly = error ? describeError(error) : null;
    return (
      <Card className="rounded-2xl border border-border bg-card shadow-sm">
        <CardContent className="p-6 lg:p-8">
          <div className="flex items-start gap-3">
            <div className="flex-shrink-0 rounded-xl bg-muted p-2.5">
              <CalendarX2 className="h-5 w-5 text-muted-foreground" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-foreground">No proposed schedule</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {friendly?.description ??
                  "A proposal appears here only while your scheduler shares one for this term. Your saved schedule is unchanged."}
              </p>
              {error && (
                <Button variant="outline" size="sm" className="mt-3" onClick={onRefresh} disabled={loading}>
                  <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                  Try again
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  const totalChanges = diff ? diff.counts.new + diff.counts.moved + diff.counts.removed : 0;
  const lastEdited = shared.lastEditedAt ? new Date(shared.lastEditedAt) : null;
  const asOf = error && lastLoadedAt ? lastLoadedAt.toLocaleString() : null;

  return (
    <Card className="rounded-2xl border border-amber-300/50 bg-card shadow-sm">
      <CardContent className="p-4 lg:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex-shrink-0 rounded-xl bg-amber-100 p-2.5 text-amber-700">
              <FileClock className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-foreground">Proposed schedule</h2>
                <Badge variant="secondary" className="rounded-full border-0 bg-amber-100 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-amber-800">
                  May change
                </Badge>
              </div>
              <p className="mt-0.5 text-sm text-muted-foreground">
                Your saved schedule is still the official one.
                {termLabel ? ` · ${termLabel}` : ""}
              </p>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={onRefresh}
            disabled={loading}
            className="h-9 rounded-xl px-4 text-xs font-medium"
          >
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>

        {asOf && (
          <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-300/50 bg-amber-50/50 p-3">
            <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0 text-amber-500" />
            <p className="text-xs text-muted-foreground">
              Showing the proposal as of <span className="font-medium text-foreground">{asOf}</span>. It may be out of
              date while the timetable service is unreachable.
            </p>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {diff && totalChanges === 0 ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
              <CheckCircle2 className="h-3.5 w-3.5" />
              No changes — this proposal matches your saved schedule.
            </span>
          ) : (
            diff && (
              <span>
                <span className="font-medium text-foreground">{totalChanges}</span> change
                {totalChanges === 1 ? "" : "s"} from your saved schedule
                {diff.counts.new > 0 ? ` · ${diff.counts.new} new` : ""}
                {diff.counts.moved > 0 ? ` · ${diff.counts.moved} moved` : ""}
                {diff.counts.removed > 0 ? ` · ${diff.counts.removed} removed` : ""}
              </span>
            )
          )}
          {lastEdited && <span>Proposal last edited {lastEdited.toLocaleString()}</span>}
        </div>

        {days.length === 0 ? (
          <p className="mt-5 text-sm text-muted-foreground">The shared proposal has no classes for this term.</p>
        ) : (
          <div className="mt-5 space-y-5">
            {days.map(({ day, rows }) => (
              <section key={day}>
                <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {DAY_LABELS[day] ?? day}
                </p>
                <div className="space-y-2">
                  {rows.map((row) => (
                    <div
                      key={`${row.entry.entryId ?? `${row.entry.startTime}-${row.entry.subjectId ?? 0}`}`}
                      className={`flex flex-col items-start gap-1.5 rounded-xl border p-3 sm:flex-row sm:items-center sm:gap-3 ${
                        row.change === "new"
                          ? "border-emerald-200 bg-emerald-50/40"
                          : row.change === "moved"
                            ? "border-amber-200 bg-amber-50/40"
                            : "border-border bg-muted/40"
                      }`}
                    >
                      <span className="flex w-full items-center gap-2 sm:w-auto">
                        <Clock className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
                        <span className="whitespace-nowrap text-xs font-medium text-foreground">
                          {formatTime12h(row.entry.startTime)} — {formatTime12h(row.entry.endTime)}
                        </span>
                        <span className="ml-auto sm:hidden">
                          <ChangeBadge change={row.change} />
                        </span>
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                        {row.entry.subjectLabel ?? `Subject #${row.entry.subjectId ?? "?"}`}
                      </span>
                      <span className="flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
                        <Users className="h-3.5 w-3.5" />
                        {row.entry.sectionLabel ?? `Section #${row.entry.sectionId ?? "?"}`}
                      </span>
                      {row.entry.roomId != null && (
                        <span className="flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
                          <MapPin className="h-3.5 w-3.5" />
                          {row.entry.roomLabel ?? `Room #${row.entry.roomId}`}
                        </span>
                      )}
                      <span className="hidden sm:inline-flex">
                        <ChangeBadge change={row.change} />
                      </span>
                      {row.change === "moved" && row.from && (
                        <span className="inline-flex items-center gap-1 whitespace-nowrap text-[11px] text-muted-foreground">
                          <ArrowRightLeft className="h-3 w-3" />
                          was {DAY_LABELS[row.from.day.toUpperCase()] ?? row.from.day} {formatTime12h(row.from.startTime)}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}

        {diff && diff.removed.length > 0 && (
          <section className="mt-6">
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Removed from the proposal
            </p>
            <div className="space-y-2">
              {diff.removed.map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-col items-start gap-1.5 rounded-xl border border-border border-dashed bg-muted/30 p-3 sm:flex-row sm:items-center sm:gap-3"
                >
                  <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                    <Clock className="h-4 w-4 flex-shrink-0" />
                    {DAY_LABELS[entry.day.toUpperCase()] ?? entry.day} · {formatTime12h(entry.startTime)} —{" "}
                    {formatTime12h(entry.endTime)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-muted-foreground line-through">
                    {entry.subject.name}
                  </span>
                  <span className="flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
                    <Users className="h-3.5 w-3.5" />
                    {entry.section.name}
                  </span>
                  <Badge variant="secondary" className="rounded-full border-0 bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Removed
                  </Badge>
                </div>
              ))}
            </div>
          </section>
        )}

        <p className="mt-6 text-[11px] text-muted-foreground">
          Proposal only — never printed or exported. Publishing it in the timetable system updates your saved
          schedule.
        </p>
      </CardContent>
    </Card>
  );
}
