import { useState, useEffect, useRef, useMemo } from "react";
import { CalendarDays, Clock, RefreshCw, BookOpen, MapPin, AlertTriangle, CalendarClock, Sun, Info } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/layout/PageHeader";
import { useSyncStream } from "@/hooks/useSyncStream";
import {
  scheduleApi,
  type ScheduleDataDto,
  type ScheduleEntryDto,
  type ScheduleTermInfo,
} from "@/lib/api";
import { useTheme } from "@/contexts/ThemeContext";
import MobileSchedule from "./components/MobileSchedule";
import ScheduleTimetable, { type TimetableEntryMeta } from "./components/ScheduleTimetable";
import ScheduleViewToggle, { type ScheduleView } from "./components/ScheduleViewToggle";
import { useDraftSchedule } from "./components/useDraftSchedule";
import { markProposalSeen, readSeenMarker } from "./components/scheduleDraftSeen";
import { buildScheduleDiff } from "./components/scheduleDiff";
import { toTimetableEntry } from "./components/proposedTimetable";
import {
  DAY_LABELS,
  formatGradeShort,
  formatSectionLabel,
  formatTime12h,
  getDayKey,
  getGradeColors,
  getTimeSlots,
  roomDisplay,
  shortenSubject,
  stripGradeSuffix,
} from "./components/ScheduleShared";

type ScheduleData = ScheduleDataDto;

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------
export default function TeacherSchedule() {
  const { colors } = useTheme();
  const { syncVersion } = useSyncStream();
  const [schedule, setSchedule] = useState<ScheduleData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedTerm, setSelectedTerm] = useState<number | null>(null);

  const fetchSchedule = async (termIndex?: number | null) => {
    try {
      const res = await scheduleApi.getMySchedule(termIndex ?? undefined);
      setSchedule(res.data);
      setError(null);
    } catch {
      setError("Failed to load schedule");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchSchedule(selectedTerm); }, [syncVersion, selectedTerm]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try { await scheduleApi.refreshSchedule(); } catch { /* fire-and-forget */ }
    setTimeout(() => setRefreshing(false), 2000);
  };

  const todayKey = getDayKey();
  const todayClasses = schedule?.byDay[todayKey] ?? [];
  const gridRows = getTimeSlots(
    schedule?.entries ?? [],
    schedule?.specialEvents ?? [],
    schedule?.timeSlots ?? [],
    schedule?.meta?.shiftWindows ?? [],
  );
  const gradeLevels = [...new Set((schedule?.entries ?? []).map(e => e.section.gradeLevel))].sort();
  const terms: ScheduleTermInfo[] = schedule?.terms ?? [];
  const meta = schedule?.meta ?? null;
  const activeTerm = selectedTerm ?? schedule?.activeTermIndex ?? schedule?.requestedTermIndex ?? null;

  // ---- Saved | Proposed (proposal is an opt-in view; Saved is the default) ----
  const [view, setView] = useState<ScheduleView>("saved");
  const [proposalNotice, setProposalNotice] = useState<"published" | "gone" | null>(null);
  const [seenMarker, setSeenMarker] = useState<string | null>(null);
  const lastSharedMarker = useRef<string | null>(null);
  const draft = useDraftSchedule(activeTerm, syncVersion);
  const sharedDraft = draft.data?.status === "shared" ? draft.data : null;
  const draftMarker = sharedDraft?.draftMarker ?? null;
  const schoolYearLabel = schedule?.schoolYear ?? null;
  const termLabel = terms.find((t) => t.order === activeTerm)?.displayLabel ?? "";

  useEffect(() => {
    setSeenMarker(readSeenMarker(schoolYearLabel, activeTerm));
  }, [schoolYearLabel, activeTerm]);

  useEffect(() => {
    if (!sharedDraft) return;
    lastSharedMarker.current = sharedDraft.draftMarker ?? lastSharedMarker.current;
    setProposalNotice(null);
  }, [draftMarker, sharedDraft]);

  // A proposal that disappears because the run was published is a good event:
  // tell the teacher their saved schedule was updated. Anything else is a
  // withdrawn/replaced proposal, and Saved is untouched.
  useEffect(() => {
    if (!draft.resolved || sharedDraft || !draft.data) return;
    if (!lastSharedMarker.current) return;
    const reason = draft.data.status === "unavailable" ? draft.data.reason : null;
    setProposalNotice(reason === "PUBLISHED_RUN_IS_NOT_A_DRAFT" ? "published" : "gone");
    lastSharedMarker.current = null;
  }, [draft.resolved, draft.data, sharedDraft]);

  // If the teacher is viewing a proposal that is gone, fall back to Saved.
  useEffect(() => {
    if (view !== "proposed" || !draft.resolved) return;
    if (sharedDraft) return;
    setView("saved");
  }, [view, draft.resolved, sharedDraft]);

  const hasNewProposal = !!draftMarker && draftMarker !== seenMarker;

  const openProposed = () => {
    setView("proposed");
    setProposalNotice(null);
    if (draftMarker) {
      markProposalSeen(schoolYearLabel, activeTerm, draftMarker);
      setSeenMarker(draftMarker);
    }
  };

  const handleViewChange = (next: ScheduleView) => {
    if (next === "saved") {
      setView("saved");
      return;
    }
    openProposed();
  };

  const viewToggle = sharedDraft ? (
    <ScheduleViewToggle
      value={view}
      onChange={handleViewChange}
      proposedAvailable
      hasNewProposal={hasNewProposal}
    />
  ) : null;

  const savedEntries = useMemo(() => schedule?.entries ?? [], [schedule?.entries]);
  const proposed = useMemo(() => {
    if (!sharedDraft) return null;
    const diff = buildScheduleDiff(sharedDraft.entries, savedEntries);
    const entries = diff.rows.map((row) => toTimetableEntry(row, savedEntries));
    const meta = new Map<string, TimetableEntryMeta>();
    const metaLabels = new Map<string, string>();
    diff.rows.forEach((row, index) => {
      if (row.change === "unchanged") return;
      meta.set(entries[index].id, {
        change: row.change,
        previousSlot: row.from
          ? `${DAY_LABELS[row.from.day.toUpperCase()] ?? row.from.day} ${formatTime12h(row.from.startTime)}`
          : undefined,
      });
      metaLabels.set(entries[index].id, row.change === "new" ? "New" : "Moved");
    });
    const byDay: Record<string, ScheduleEntryDto[]> = {
      MONDAY: [], TUESDAY: [], WEDNESDAY: [], THURSDAY: [], FRIDAY: [],
    };
    for (const entry of entries) {
      if (byDay[entry.day]) byDay[entry.day].push(entry);
    }
    return {
      entries,
      meta,
      metaLabels,
      diff,
      byDay,
      gridRows: getTimeSlots(
        entries,
        schedule?.specialEvents ?? [],
        schedule?.timeSlots ?? [],
        schedule?.meta?.shiftWindows ?? [],
      ),
    };
  }, [sharedDraft, savedEntries, schedule?.specialEvents, schedule?.timeSlots, schedule?.meta?.shiftWindows]);

  const changeCount = proposed
    ? proposed.diff.counts.new + proposed.diff.counts.moved + proposed.diff.counts.removed
    : 0;

  const proposalBanner = proposed ? (
    <div className="border-b border-amber-300/50 bg-amber-50/60 px-4 py-3 lg:px-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="font-semibold text-amber-800 dark:text-amber-300">Proposed schedule — may change</span>
        <span className="text-muted-foreground">Your saved schedule is still the official one.</span>
        {sharedDraft?.lastEditedAt && (
          <span className="text-muted-foreground">
            Last edited {new Date(sharedDraft.lastEditedAt).toLocaleString()}
          </span>
        )}
        <span className="text-muted-foreground">
          {changeCount === 0
            ? "No changes from your saved schedule."
            : `${changeCount} change${changeCount === 1 ? "" : "s"} from your saved schedule`}
        </span>
      </div>
    </div>
  ) : null;

  const proposalFooter = proposed && proposed.diff.removed.length > 0 ? (
    <div>
      <p className="text-xs font-medium text-muted-foreground">Not in this proposal</p>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {proposed.diff.removed.map((entry) => (
          <span key={entry.id} className="rounded-full bg-muted px-2.5 py-1 text-[11px] text-muted-foreground">
            <span className="font-medium text-foreground line-through">{entry.subject.name}</span> ·{" "}
            {entry.section.name} · {DAY_LABELS[entry.day.toUpperCase()] ?? entry.day} {formatTime12h(entry.startTime)}
          </span>
        ))}
      </div>
    </div>
  ) : null;

  const savedPanel = (
    <ScheduleTimetable
      entries={savedEntries}
      specialEvents={schedule?.specialEvents}
      timeSlots={schedule?.timeSlots}
      shiftWindows={schedule?.meta?.shiftWindows}
      badge="published"
      termLabel={termLabel}
      empty={<p className="text-sm text-muted-foreground">No published classes for this term.</p>}
    />
  );

  const proposedPanel = proposed ? (
    <ScheduleTimetable
      entries={proposed.entries}
      meta={proposed.meta}
      specialEvents={schedule?.specialEvents}
      timeSlots={schedule?.timeSlots}
      shiftWindows={schedule?.meta?.shiftWindows}
      badge="draft"
      termLabel={termLabel}
      banner={proposalBanner}
      footer={proposalFooter}
      empty={<p className="text-sm text-muted-foreground">This proposal has no classes for this term.</p>}
    />
  ) : null;

  const headerBusy = view === "proposed" ? draft.loading : refreshing;
  const handleHeaderRefresh = view === "proposed" ? draft.refresh : handleRefresh;

  const proposalLoading = (
    <Card className="rounded-2xl border border-border bg-card shadow-sm">
      <CardContent className="p-8 text-center">
        <p className="text-sm font-medium text-muted-foreground">Loading the proposed schedule…</p>
      </CardContent>
    </Card>
  );

  const proposalHint = view === "saved" && sharedDraft && hasNewProposal ? (
    <button
      type="button"
      onClick={openProposed}
      className="inline-flex items-center gap-2 self-start rounded-full border border-border bg-muted/50 px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-muted"
    >
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-amber-500" />
      New proposed schedule{termLabel ? ` · ${termLabel}` : ""}
    </button>
  ) : null;

  // ---- Shared fragments (contract §7.5: surface gaps/conflicts to a human) ----
  const notices = (
    <>
      {meta?.conflict === "ACTIVE_SCHOOL_YEAR_AMBIGUOUS" && (
        <Card className="border border-destructive/30 bg-destructive/5 rounded-2xl">
          <CardContent className="p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-destructive flex-shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-foreground">Schedule sync paused — ambiguous school year</p>
              <p className="text-sm text-muted-foreground mt-0.5">
                ATLAS reports more than one active school year. An administrator must choose which year is current
                before schedules can sync again.
              </p>
            </div>
          </CardContent>
        </Card>
      )}
      {(meta?.snapshotGaps?.length ?? 0) > 0 && (
        <Card className="border border-amber-300/40 bg-amber-50/50 rounded-2xl">
          <CardContent className="p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-500 flex-shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-foreground">Schedule data may be incomplete</p>
              <p className="text-sm text-muted-foreground mt-0.5">
                The ATLAS timetable snapshot reports gaps:{" "}
                <span className="font-medium text-foreground">{meta!.snapshotGaps.join(", ")}</span>
              </p>
            </div>
          </CardContent>
        </Card>
      )}
      {meta?.isHistorical && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Info className="w-4 h-4" />
          <span>Viewing a historical (archived) school year.</span>
        </div>
      )}
      {proposalNotice && view === "saved" && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Info className="w-4 h-4" />
          <span>
            {proposalNotice === "published"
              ? "Your schedule was updated."
              : "This proposal is no longer available. Your saved schedule is unchanged."}
          </span>
        </div>
      )}
      {(schedule?.hiddenCount ?? 0) > 0 && (schedule?.count ?? 0) > 0 && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Info className="w-4 h-4" />
          <span>
            {schedule!.hiddenCount} timetable entr{schedule!.hiddenCount === 1 ? "y" : "ies"} hidden — no learners
            are enrolled in {schedule!.hiddenGradeLevels.map(formatGradeShort).join(", ")} this school year.
          </span>
        </div>
      )}
    </>
  );

  const termChips = terms.length > 1 ? (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Term:</span>
      {terms.map((t) => {
        const isActive = t.order === activeTerm;
        return (
          <button
            key={t.identity}
            type="button"
            onClick={() => setSelectedTerm(t.order)}
            className={`min-h-12 rounded-full border px-3 text-xs font-medium transition-colors lg:min-h-0 lg:py-1.5 ${
              isActive
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-background text-muted-foreground border-border hover:bg-muted"
            }`}
          >
            {t.displayLabel}
          </button>
        );
      })}
    </div>
  ) : null;

  const gradeLegend = gradeLevels.length > 1 ? (
    <div className="flex items-center gap-2.5 flex-wrap">
      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Grade Levels:</span>
      {gradeLevels.map((gl) => {
        const gc = getGradeColors(gl);
        return (
          <span key={gl} className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${gc.badge}`}>
            <span className={`w-2 h-2 rounded-full ${gc.dot}`} />
            {formatGradeShort(gl)}
          </span>
        );
      })}
    </div>
  ) : null;

  const filterContent = termChips || gradeLegend || viewToggle ? (
    <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center lg:gap-x-8">
      {termChips}
      {gradeLegend}
      {viewToggle && <div className="self-start lg:ml-auto">{viewToggle}</div>}
    </div>
  ) : null;

  // ---- Loading ----
  if (loading) {
    return (
      <div className="space-y-6 animate-fade-in pb-12">
        <div className="flex items-center justify-center h-[60vh]">
          <div className="text-center">
            <div className="relative w-24 h-24 mx-auto mb-6">
              <div className="absolute inset-0 rounded-full border-4 border-slate-100" />
              <div className="absolute inset-0 rounded-full border-4 border-t-transparent animate-spin" style={{ borderColor: colors.primary, borderTopColor: "transparent" }} />
              <div className="absolute inset-0 flex items-center justify-center">
                <CalendarDays className="w-8 h-8 animate-pulse" style={{ color: colors.primary }} />
              </div>
            </div>
            <p className="text-muted-foreground font-semibold text-lg animate-pulse">Loading your schedule...</p>
          </div>
        </div>
      </div>
    );
  }

  // ---- Error ----
  if (error) {
    return (
      <div className="space-y-6 animate-fade-in pb-12">
        <Card className="rounded-2xl border border-border bg-card shadow-sm">
          <CardContent className="py-32 text-center">
            <div className="w-24 h-24 bg-red-50 rounded-[2.5rem] flex items-center justify-center mx-auto mb-8 shadow-sm">
              <AlertTriangle className="w-10 h-10 text-red-400" />
            </div>
            <h3 className="font-bold text-foreground text-2xl mb-3">Unable to Load Schedule</h3>
            <p className="text-muted-foreground max-w-sm mx-auto font-medium text-lg leading-relaxed">{error}</p>
            <Button onClick={() => fetchSchedule(selectedTerm)} className="mt-6 h-12 px-8 rounded-2xl text-white font-bold shadow-lg" style={{ backgroundColor: colors.primary }}>
              Try Again
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // ---- Empty ----
  if (!schedule || schedule.count === 0) {
    return (
      <div className="space-y-6 animate-fade-in pb-12">
        {/* Header */}
        <PageHeader
          title="My Schedule"
          description={`S.Y. ${schedule?.schoolYear ?? ""}`}
          footer={filterContent}
        />

        {notices}
        {proposalHint}

        {view === "proposed" ? (
          proposed ? (
          <>
            <div className="lg:hidden">
              <MobileSchedule
                totalClasses={proposed.entries.length}
                terms={terms}
                activeTerm={activeTerm}
                onTermChange={setSelectedTerm}
                todayKey={todayKey}
                byDay={proposed.byDay}
                gridRows={proposed.gridRows}
                refreshing={draft.loading}
                onRefresh={draft.refresh}
                notices={notices}
                viewBadge="Draft"
                banner={proposalBanner}
                footer={proposalFooter}
                entryMeta={proposed.metaLabels}
              />
            </div>
            <div className="hidden lg:block">{proposedPanel}</div>
          </>
          ) : (
            proposalLoading
          )
        ) : (
          <Card className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
          <CardContent className="p-10 flex flex-col items-center justify-center text-center">
            <div className="w-20 h-20 rounded-[1.75rem] bg-muted flex items-center justify-center mb-6">
              <CalendarClock className="w-9 h-9 text-muted-foreground" />
            </div>
            <h3 className="font-bold text-foreground text-2xl mb-2">
              {(schedule?.hiddenCount ?? 0) > 0 ? "No Classes This School Year" : "No Schedule Published"}
            </h3>
            <p className="text-muted-foreground font-medium max-w-sm mx-auto leading-relaxed mb-8 text-center">
              {(schedule?.hiddenCount ?? 0) > 0
                ? `Your published timetable only covers ${schedule!.hiddenGradeLevels.map(formatGradeShort).join(", ")}, and no learners are enrolled in ${schedule!.hiddenGradeLevels.length === 1 ? "that grade level" : "those grade levels"} this school year. Classes will appear here once learners are enrolled.`
                : "Your weekly timetable will appear here once your administrator publishes it."}
            </p>

            {/* Feature hints */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 max-w-xl mx-auto">
              <div className="flex items-center gap-3 p-3 rounded-xl bg-muted/40 border border-border">
                <div className="w-8 h-8 rounded-lg bg-emerald-50 flex items-center justify-center flex-shrink-0">
                  <CalendarDays className="w-4 h-4 text-emerald-500" />
                </div>
                <div className="text-left">
                  <p className="text-xs font-bold text-foreground">Weekly Grid</p>
                  <p className="text-[11px] text-muted-foreground">Mon–Fri timetable</p>
                </div>
              </div>
              <div className="flex items-center gap-3 p-3 rounded-xl bg-muted/40 border border-border">
                <div className="w-8 h-8 rounded-lg bg-blue-50 flex items-center justify-center flex-shrink-0">
                  <Clock className="w-4 h-4 text-blue-500" />
                </div>
                <div className="text-left">
                  <p className="text-xs font-bold text-foreground">Time Slots</p>
                  <p className="text-[11px] text-muted-foreground">Period-by-period</p>
                </div>
              </div>
              <div className="flex items-center gap-3 p-3 rounded-xl bg-muted/40 border border-border">
                <div className="w-8 h-8 rounded-lg bg-amber-50 flex items-center justify-center flex-shrink-0">
                  <Sun className="w-4 h-4 text-amber-500" />
                </div>
                <div className="text-left">
                  <p className="text-xs font-bold text-foreground">Today&apos;s Classes</p>
                  <p className="text-[11px] text-muted-foreground">Quick glance at today</p>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
        )}
      </div>
    );
  }

  // ---- Main render ----
  return (
    <div className="animate-fade-in pb-12">
      <div className="lg:hidden">
        {viewToggle && <div className="mb-3 flex justify-end">{viewToggle}</div>}
        {view === "proposed" ? (
          proposed ? (
            <MobileSchedule
              totalClasses={proposed.entries.length}
              terms={terms}
              activeTerm={activeTerm}
              onTermChange={setSelectedTerm}
              todayKey={todayKey}
              byDay={proposed.byDay}
              gridRows={proposed.gridRows}
              refreshing={draft.loading}
              onRefresh={draft.refresh}
              notices={notices}
              viewBadge="Draft"
              banner={proposalBanner}
              footer={proposalFooter}
              entryMeta={proposed.metaLabels}
            />
          ) : (
            proposalLoading
          )
        ) : (
          <MobileSchedule
            totalClasses={schedule.count}
            terms={terms}
            activeTerm={activeTerm}
            onTermChange={setSelectedTerm}
            todayKey={todayKey}
            byDay={schedule.byDay}
            gridRows={gridRows}
            refreshing={refreshing}
            onRefresh={handleRefresh}
            notices={notices}
            viewBadge="Published"
          />
        )}
      </div>

      <div className="hidden space-y-6 lg:block">
      {/* Desktop header */}
      <div className="hidden lg:block">
        <PageHeader
          title="My Schedule"
          description={
            view === "proposed" && proposed
              ? `S.Y. ${schedule.schoolYear} · Proposed schedule · ${proposed.entries.length} class${proposed.entries.length === 1 ? "" : "es"}`
              : `S.Y. ${schedule.schoolYear} · ${schedule.count} class${schedule.count !== 1 ? "es" : ""} per week`
          }
          footer={filterContent}
          actions={
            <Button
              onClick={handleHeaderRefresh}
              disabled={headerBusy}
              variant="outline"
              className="h-12 px-6 rounded-xl border-border text-foreground font-semibold hover:bg-muted text-sm shadow-sm"
            >
              <RefreshCw className={`w-4 h-4 mr-2 ${headerBusy ? "animate-spin" : ""}`} />
              {headerBusy ? (view === "proposed" ? "Refreshing..." : "Syncing...") : "Refresh"}
            </Button>
          }
        />
      </div>

      {notices}
      {proposalHint}

      {view === "proposed" ? (proposedPanel ?? proposalLoading) : (
        <>
      {savedPanel}

      {/* Today's Classes — desktop */}
      {todayClasses.length > 0 && (
        <Card className="hidden overflow-hidden rounded-2xl border border-border bg-card shadow-sm lg:block">
          <CardContent className="p-6">
            <div className="flex items-center justify-between mb-6">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-primary text-primary-foreground">
                  <Clock className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-foreground">Today&apos;s Classes</h2>
                  <p className="text-muted-foreground text-xs font-bold uppercase tracking-widest mt-0.5">{DAY_LABELS[todayKey]}</p>
                </div>
              </div>
              <Badge variant="secondary" className="px-3 py-1.5 rounded-full text-xs font-bold border-0" style={{ backgroundColor: `${colors.primary}15`, color: colors.primary }}>
                {todayClasses.length} class{todayClasses.length !== 1 ? "es" : ""}
              </Badge>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {todayClasses.map((entry, idx) => {
                const gc = getGradeColors(entry.section.gradeLevel);
                return (
                  <div key={entry.id} className={`rounded-2xl border ${gc.cell} p-5 transition-all hover:shadow-md hover:-translate-y-0.5 flex flex-col h-full`}>
                    {/* Period + Time row */}
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Period {idx + 1}</span>
                      <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest whitespace-nowrap">{formatTime12h(entry.startTime)} – {formatTime12h(entry.endTime)}</span>
                    </div>
                    {/* Subject */}
                    <p className={`text-lg font-bold ${gc.text} leading-tight line-clamp-2`} title={entry.subject.name}>{shortenSubject(stripGradeSuffix(entry.subject.name))}</p>
                    {/* Grade + Section */}
                    <p className="text-sm font-bold text-muted-foreground mt-1.5">
                      {formatSectionLabel(entry.section.gradeLevel, entry.section.name)}
                    </p>
                    {/* Room — label from the ATLAS crosswalk (§4.3) */}
                    <div className="mt-auto pt-3">
                      {roomDisplay(entry) ? (
                        <div className="flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
                          <span className="text-xs font-bold text-muted-foreground" title={roomDisplay(entry)!.title}>
                            {roomDisplay(entry)!.text}
                          </span>
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">&nbsp;</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* No classes today — desktop */}
      {todayClasses.length === 0 && todayKey && (
        <Card className="hidden overflow-hidden rounded-2xl border border-border bg-card shadow-sm lg:block">
          <CardContent className="p-6 text-center">
            <BookOpen className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
            <p className="font-bold text-foreground text-lg">No Classes Today</p>
            <p className="text-muted-foreground text-sm font-semibold mt-1">{DAY_LABELS[todayKey]} is free!</p>
          </CardContent>
        </Card>
      )}
        </>
      )}

      </div>
    </div>
  );
}

