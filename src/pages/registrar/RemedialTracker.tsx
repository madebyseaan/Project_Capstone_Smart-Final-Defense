import { useState, useEffect, useCallback, Fragment, useMemo } from "react";
import {
  AlertTriangle,
  RefreshCw,
  Search,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Calendar,
  CloudDownload,
  FlaskConical,
  Users,
  Clock,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { registrarApi } from "@/lib/api";
import { useTheme } from "@/contexts/ThemeContext";
import { PageHeader } from "@/components/layout/PageHeader";
import { StatCard } from "@/components/layout/StatCard";
import { LoadingSkeleton, EmptyState } from "@/components/data-table";
import { toast } from "@/lib/toast";
import { RemedialHistoryTable } from "./components/RemedialHistoryTable";
import { CompleteRemedialDialog, type PendingSubject } from "./components/CompleteRemedialDialog";
import {
  RemedialStudentRow,
  RemedialExpandedPanel,
  type RemedialStudent,
} from "./components/RemedialStudentRow";
import { SyncProgressModal } from "@/components/common/SyncProgressModal";

const EMPTY_SUBJECTS: PendingSubject[] = [];

type RemedialStats = {
  learners: number;
  cycles: number;
  pendingRows: number;
  deferredRows: number;
  awaitingEnrollment: number;
};

type SyncSummary = {
  fetched: number;
  matched: number;
  resolvedInSmart: number;
  carried: number;
  remedialCreated: number;
  needsAttention: number;
  studentsNotFound: number;
};

const EMPTY_STATS: RemedialStats = {
  learners: 0,
  cycles: 0,
  pendingRows: 0,
  deferredRows: 0,
  awaitingEnrollment: 0,
};

export default function RemedialTracker() {
  const { colors } = useTheme();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<RemedialStudent[]>([]);
  const [stats, setStats] = useState<RemedialStats>(EMPTY_STATS);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Edit state for expanded row
  const [editMarks, setEditMarks] = useState<Record<string, number | "">>({});
  const [conductedFrom, setConductedFrom] = useState(() => localStorage.getItem("remedial_conductedFrom") ?? "");
  const [conductedTo, setConductedTo] = useState(() => localStorage.getItem("remedial_conductedTo") ?? "");
  const [savingAndCompleting, setSavingAndCompleting] = useState(false);
  const [confirmDialogStudent, setConfirmDialogStudent] = useState<RemedialStudent | null>(null);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [syncStatus, setSyncStatus] = useState<"idle" | "syncing" | "success" | "error">("idle");
  const [syncError, setSyncError] = useState<string | undefined>();
  const [syncSummary, setSyncSummary] = useState<SyncSummary | null>(null);
  const [schoolYears, setSchoolYears] = useState<string[]>([]);
  const [selectedSY, setSelectedSY] = useState<string>("");
  const [viewMode, setViewMode] = useState<"pending" | "history">("pending");
  const [historyItems, setHistoryItems] = useState<RemedialStudent[]>([]);
  const [historyMeta, setHistoryMeta] = useState<{ total: number; totalPages: number }>({ total: 0, totalPages: 1 });
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyYearFilter, setHistoryYearFilter] = useState<string>("all");

  const load = useCallback(async (p = 1, silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await registrarApi.getRemedialPending({ page: p, limit: 500, schoolYear: selectedSY || undefined });
      const payload = res.data as {
        items?: RemedialStudent[];
        meta?: { total: number; totalPages: number; stats?: RemedialStats };
      };
      setItems(payload.items ?? []);
      setStats(payload.meta?.stats ?? EMPTY_STATS);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to load remedial data.";
      setError(message);
      setItems([]);
      setStats(EMPTY_STATS);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [selectedSY]);

  const loadHistory = useCallback(async (p = 1) => {
    setHistoryLoading(true);
    try {
      const params: { schoolYear?: string; page?: number; limit?: number } = { page: p, limit: 500 };
      if (historyYearFilter !== "all") params.schoolYear = historyYearFilter;
      const res = await registrarApi.getRemedialHistory(params);
      const payload = res.data as { items?: RemedialStudent[]; meta?: { total: number; totalPages: number } };
      setHistoryItems(payload.items ?? []);
      setHistoryMeta(payload.meta ?? { total: 0, totalPages: 1 });
    } catch {
      setHistoryItems([]);
    } finally {
      setHistoryLoading(false);
    }
  }, [historyYearFilter]);

  useEffect(() => {
    if (viewMode === "pending") {
      void load(page);
    } else {
      void loadHistory(page);
    }
  }, [page, load, loadHistory, viewMode]);

  useEffect(() => {
    registrarApi.getSchoolYears().then((res) => {
      const data = res.data as { schoolYears?: string[]; activeSchoolYear?: string | null };
      const years = data.schoolYears ?? [];
      setSchoolYears(years);
      if (years.length > 0 && !selectedSY) {
        const active = data.activeSchoolYear;
        setSelectedSY(active && years.includes(active) ? active : years[0]);
      }
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (conductedFrom) localStorage.setItem("remedial_conductedFrom", conductedFrom);
  }, [conductedFrom]);

  useEffect(() => {
    if (conductedTo) localStorage.setItem("remedial_conductedTo", conductedTo);
  }, [conductedTo]);

  const handleSync = async () => {
    const confirmed = window.confirm(
      "Pull conditionally promoted learners from EnrollPro?\n\n" +
      "This will:\n" +
      "- Tag open cycles carried into " + (selectedSY || "this school year") + "\n" +
      "- Create remedial rows on the failed school year (used by SF10)\n" +
      "- Never re-open a cycle already completed in SMART"
    );
    if (!confirmed) return;
    setSyncModalOpen(true);
    setSyncStatus("syncing");
    setSyncError(undefined);
    setSyncSummary(null);
    try {
      const res = await registrarApi.syncRemedialFromEnrollPro(selectedSY || undefined);
      const result = res.data as {
        fetched?: number;
        matched?: number;
        resolvedInSmart?: number;
        carried?: number;
        remedialCreated?: number;
        needsAttention?: unknown[];
        studentsNotFound?: string[];
      };
      setSyncSummary({
        fetched: result.fetched ?? 0,
        matched: result.matched ?? 0,
        resolvedInSmart: result.resolvedInSmart ?? 0,
        carried: result.carried ?? 0,
        remedialCreated: result.remedialCreated ?? 0,
        needsAttention: result.needsAttention?.length ?? 0,
        studentsNotFound: result.studentsNotFound?.length ?? 0,
      });
      toast.success(`Sync complete: ${result.fetched ?? 0} CP in EnrollPro, ${result.carried ?? 0} cycle row(s) carried`);
      setSyncStatus("success");
      await load(page, true);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to sync from EnrollPro";
      setSyncStatus("error");
      setSyncError(message);
    }
  };

  const filtered = useMemo(() => {
    if (!search) return items;
    const q = search.toLowerCase();
    return items.filter((item) => {
      const name = `${item.lastName ?? ""} ${item.firstName ?? ""}`.toLowerCase();
      const lrn = String(item.lrn ?? "");
      return name.includes(q) || lrn.includes(q);
    });
  }, [items, search]);

  const rowKey = useCallback((s: RemedialStudent) => `${s.enrollmentId}::${s.cycleSchoolYear ?? s.schoolYear}`, []);

  const totalPages = Math.max(1, Math.ceil(filtered.length / limit));
  const paginated = useMemo(
    () => filtered.slice((page - 1) * limit, page * limit),
    [filtered, page, limit]
  );

  const handleDefer = useCallback(async () => {
    const confirmed = window.confirm(
      "Carry every open remedial cycle in " + (selectedSY || "this school year") + " forward?\n\n" +
      "Use this only for learners who will not re-enroll. They stay open on the learner's record and no longer block rollover."
    );
    if (!confirmed) return;
    try {
      const res = await registrarApi.deferRemedialCycles(selectedSY || undefined);
      const result = res.data as { studentsDeferred: number; rowsDeferred: number };
      toast.success(`Deferred ${result.rowsDeferred} row(s) for ${result.studentsDeferred} learner(s)`);
      await load(page, true);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to defer remedial cycles");
    }
  }, [selectedSY, load, page]);

  const toggleExpand = useCallback((key: string) => {
    setExpandedId((prev) => (prev === key ? null : key));
    setEditMarks({});
  }, []);

  // RCM is a whole number from 60 to 100 — reject any other keystroke/paste
  const handleMarkChange = useCallback((rcId: string, value: string) => {
    if (value === "") {
      setEditMarks((prev) => ({ ...prev, [rcId]: "" }));
      return;
    }
    if (!/^\d{1,3}$/.test(value)) return;
    const num = Number(value);
    if (num > 100) return;
    setEditMarks((prev) => ({ ...prev, [rcId]: num }));
  }, []);

  // Check if a student's open rows all have valid RCM and dates
  const canComplete = useCallback((student: RemedialStudent): { ok: boolean; reason?: string } => {
    const pendingRows = student.remedialClasses.filter((rc) => rc.status !== "COMPLETED");
    const missingRcm = pendingRows.filter((rc) => {
      const mark = editMarks[rc.id] ?? rc.remedialMark;
      return mark === null || mark === undefined || mark === "";
    });
    if (missingRcm.length > 0) {
      return { ok: false, reason: `Missing RCM: ${missingRcm.map((r) => r.subjectName).join(", ")}` };
    }
    const invalidRcm = pendingRows.filter((rc) => {
      const mark = editMarks[rc.id] ?? rc.remedialMark;
      return typeof mark === "number" && (!Number.isInteger(mark) || mark < 60 || mark > 100);
    });
    if (invalidRcm.length > 0) {
      return { ok: false, reason: `RCM must be a whole number from 60 to 100: ${invalidRcm.map((r) => r.subjectName).join(", ")}` };
    }
    if (!conductedFrom || !conductedTo) {
      return { ok: false, reason: "Conducted date range is required" };
    }
    return { ok: true };
  }, [editMarks, conductedFrom, conductedTo]);

  const handleSaveAndComplete = useCallback(async (student: RemedialStudent) => {
    // Guard: all open rows must have RCM
    const pendingRows = student.remedialClasses.filter((rc) => rc.status !== "COMPLETED");
    const missingRcm = pendingRows.filter((rc) => {
      const mark = editMarks[rc.id] ?? rc.remedialMark;
      return mark === null || mark === undefined || mark === "";
    });
    if (missingRcm.length > 0) {
      toast.error(`Missing RCM for: ${missingRcm.map((r) => r.subjectName).join(", ")}`);
      return;
    }

    // Guard: RCM must be a whole number from 60 to 100
    const invalidRcm = pendingRows.filter((rc) => {
      const mark = editMarks[rc.id] ?? rc.remedialMark;
      return typeof mark === "number" && (!Number.isInteger(mark) || mark < 60 || mark > 100);
    });
    if (invalidRcm.length > 0) {
      toast.error(`RCM must be a whole number from 60 to 100 for: ${invalidRcm.map((r) => r.subjectName).join(", ")}`);
      return;
    }

    // Guard: conducted dates required
    if (!conductedFrom || !conductedTo) {
      toast.error("Set the conducted date range before completing.");
      return;
    }

    setSavingAndCompleting(true);
    try {
      // 1. One combined PATCH per row (mark + dates), all in parallel
      await Promise.all(
        student.remedialClasses.map((rc) => {
          const patch: { remedialMark?: number; conductedFrom: string; conductedTo: string } = {
            conductedFrom,
            conductedTo,
          };
          const mark = editMarks[rc.id];
          if (rc.status !== "COMPLETED" && typeof mark === "number") {
            patch.remedialMark = mark;
          }
          return registrarApi.updateRemedialRow(rc.id, patch);
        })
      );

      // 2. Complete remedial on the cycle-owner enrollment (the failed year).
      //    The row identity stays the current-year enrollment.
      const res = await registrarApi.completeRemedial(student.cycleEnrollmentId ?? student.enrollmentId, {
        conductedFrom,
        conductedTo,
        cycleSchoolYear: student.cycleSchoolYear,
      });
      const result = res.data as { previousStatus: string; newStatus: string };
      toast.success(`Remedial completed: ${result.previousStatus} → ${result.newStatus}`);
      setConfirmDialogStudent(null);
      setEditMarks({});
      await load(page, true);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to save & complete remedial";
      toast.error(message);
    } finally {
      setSavingAndCompleting(false);
    }
  }, [editMarks, conductedFrom, conductedTo, load, page]);

  const computeRfg = useCallback((original: number, rcm: number) =>
    Math.round(((original + rcm) / 2) * 10) / 10, []);

  // Stable dialog callbacks so the memoized dialog doesn't re-render on every keystroke
  const openConfirmDialog = useCallback((student: RemedialStudent) => {
    setConfirmDialogStudent(student);
  }, []);

  const closeConfirmDialog = useCallback(() => {
    setConfirmDialogStudent(null);
  }, []);

  const handleDialogConfirm = useCallback((student: RemedialStudent) => {
    void handleSaveAndComplete(student);
  }, [handleSaveAndComplete]);

  // Dialog props (memoized)
  const dialogPendingSubjects = useMemo(() => {
    if (!confirmDialogStudent) return EMPTY_SUBJECTS;
    return confirmDialogStudent.remedialClasses
      .filter((rc) => rc.status !== "COMPLETED")
      .map((rc) => {
        const raw = editMarks[rc.id] ?? rc.remedialMark;
        return {
          id: rc.id,
          subjectName: rc.subjectName,
          originalGrade: rc.originalGrade,
          effectiveMark: typeof raw === "number" ? raw : null,
        };
      });
  }, [confirmDialogStudent, editMarks]);

  const dialogValidation = useMemo(
    () => (confirmDialogStudent ? canComplete(confirmDialogStudent) : { ok: false }),
    [confirmDialogStudent, canComplete]
  );

  return (
    <div className="space-y-6 animate-fade-in w-full">
      <Card className="overflow-hidden rounded-xl border border-border bg-card p-0 shadow-sm">
        <div className="p-4 lg:p-5">
          <PageHeader
            title="Remedial Tracker"
            description="Manage remedial classes for conditionally promoted students."
            variant="plain"
            actions={
              <div className="flex items-center gap-2">
                <Button
                  onClick={() => void handleSync()}
                  variant="default"
                  size="sm"
                  className="font-semibold text-xs shadow-sm shadow-primary/20"
                  disabled={syncStatus === "syncing"}
                >
                  <CloudDownload className="w-4 h-4 mr-1.5" />
                  Sync from EnrollPro
                </Button>
                {stats.pendingRows > 0 && (
                  <Button
                    onClick={() => void handleDefer()}
                    variant="outline"
                    size="sm"
                    className="border-border/70 bg-background hover:bg-muted/70 text-foreground font-medium text-xs"
                    title="Carry open cycles forward for learners who will not re-enroll"
                  >
                    Defer open cycles
                  </Button>
                )}
                <Button
                  onClick={() => void load(page)}
                  variant="outline"
                  size="sm"
                  className="border-border/70 bg-background hover:bg-muted/70 text-foreground font-medium text-xs"
                >
                  <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Refresh
                </Button>
              </div>
            }
          />
        </div>

        {/* View Mode Tabs */}
        <div className="border-t border-border p-4 lg:p-5">
          <div className="flex items-center gap-1 bg-muted p-1 rounded-lg w-fit">
            <button
              className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors ${
                viewMode === "pending" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
              }`}
              onClick={() => { setViewMode("pending"); setPage(1); }}
            >
              Pending
            </button>
            <button
              className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors ${
                viewMode === "history" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
              }`}
              onClick={() => { setViewMode("history"); setPage(1); }}
            >
              History
            </button>
          </div>
        </div>

        {/* Stats Row */}
        {viewMode === "pending" && (
          <div className="border-t border-border p-4 lg:p-5 space-y-3">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatCard
                label="Learners"
                value={stats.learners}
                numericValue={stats.learners}
                icon={<Users className="w-5 h-5 text-primary" />}
                iconClassName="bg-primary/10"
                className="border border-border bg-muted/30 shadow-none"
              />
              <StatCard
                label="Open Cycles"
                value={stats.cycles}
                numericValue={stats.cycles}
                icon={<Clock className="w-5 h-5 text-primary" />}
                iconClassName="bg-primary/10"
                className="border border-border bg-muted/30 shadow-none"
              />
              <StatCard
                label="Pending Rows"
                value={stats.pendingRows}
                numericValue={stats.pendingRows}
                icon={<AlertTriangle className="w-5 h-5 text-primary" />}
                iconClassName="bg-primary/10"
                className="border border-border bg-muted/30 shadow-none"
              />
              <StatCard
                label="Carried Rows"
                value={stats.deferredRows}
                numericValue={stats.deferredRows}
                icon={<FlaskConical className="w-5 h-5 text-primary" />}
                iconClassName="bg-primary/10"
                className="border border-border bg-muted/30 shadow-none"
              />
            </div>
            {stats.awaitingEnrollment > 0 && (
              <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2">
                <Users className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                <p className="text-xs text-muted-foreground">
                  <span className="font-semibold text-foreground">{stats.awaitingEnrollment}</span>{" "}
                  conditionally promoted learner{stats.awaitingEnrollment !== 1 ? "s are" : " is"} not yet enrolled in{" "}
                  {selectedSY || "this school year"}. They appear here once enrollment is recorded.
                </p>
              </div>
            )}
            {syncSummary && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">Last EnrollPro sync</span>
                <span>CP in EnrollPro <span className="font-semibold text-foreground tabular-nums">{syncSummary.fetched}</span></span>
                <span>matched <span className="font-semibold text-foreground tabular-nums">{syncSummary.matched}</span></span>
                <span>already resolved <span className="font-semibold text-foreground tabular-nums">{syncSummary.resolvedInSmart}</span></span>
                <span>carried <span className="font-semibold text-foreground tabular-nums">{syncSummary.carried}</span></span>
                <span>new rows <span className="font-semibold text-foreground tabular-nums">{syncSummary.remedialCreated}</span></span>
                {(syncSummary.needsAttention > 0 || syncSummary.studentsNotFound > 0) && (
                  <span className="font-medium text-destructive">
                    needs attention {syncSummary.needsAttention + syncSummary.studentsNotFound}
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Main Table Card */}
      {viewMode === "pending" && (<>
      <Card className="border border-border bg-card overflow-hidden rounded-xl p-0 shadow-sm">
        <div className="px-6 py-4 border-b border-slate-100">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-foreground">Remedial Students</h2>
              <p className="text-sm text-muted-foreground">
                {filtered.length} student{filtered.length !== 1 ? "s" : ""} found
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {schoolYears.length > 0 && (
                <Select
                  value={selectedSY}
                  onValueChange={(v) => {
                    if (v) {
                      setSelectedSY(v);
                      setPage(1);
                    }
                  }}
                >
                  <SelectTrigger className="w-36 h-9 rounded-lg text-xs">
                    <SelectValue placeholder="School Year" />
                  </SelectTrigger>
                  <SelectContent>
                    {schoolYears.map((sy) => (
                      <SelectItem key={sy} value={sy}>{sy}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
                <Input
                  placeholder="Search name or LRN..."
                  aria-label="Search learners by name or LRN"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  className="pl-8 h-9 w-56 rounded-lg text-xs"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-muted-foreground">Rows:</span>
                <Select
                  value={String(limit)}
                  onValueChange={(v) => {
                    setLimit(Number(v));
                    setPage(1);
                  }}
                >
                  <SelectTrigger className="w-16 h-9 rounded-lg text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="10">10</SelectItem>
                    <SelectItem value="15">15</SelectItem>
                    <SelectItem value="25">25</SelectItem>
                    <SelectItem value="50">50</SelectItem>
                    <SelectItem value="100">100</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>

          {/* Conducted Date Range — applies to all students */}
          {items.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 mt-3 pt-3 border-t border-border">
              <span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
                <Calendar className="w-4 h-4" />
                Conducted
              </span>
              <input
                type="date"
                value={conductedFrom}
                onChange={(e) => setConductedFrom(e.target.value)}
                className="border border-border rounded-lg px-2 py-1 text-sm bg-background text-foreground"
              />
              <span className="text-muted-foreground">–</span>
              <input
                type="date"
                value={conductedTo}
                onChange={(e) => setConductedTo(e.target.value)}
                className="border border-border rounded-lg px-2 py-1 text-sm bg-background text-foreground"
              />
              {(conductedFrom || conductedTo) && (
                <span className="text-xs text-muted-foreground">Applies to all students</span>
              )}
            </div>
          )}
        </div>
        <CardContent className="p-0">
          {error ? (
            <div className="flex flex-col items-center justify-center h-64 text-center">
              <div className="w-16 h-16 bg-destructive/10 rounded-full flex items-center justify-center mb-4">
                <AlertTriangle className="w-8 h-8 text-destructive" />
              </div>
              <h2 className="text-xl font-semibold text-foreground mb-2">Unable to Load Remedial Data</h2>
              <p className="text-muted-foreground mb-4">{error}</p>
              <Button onClick={() => void load(page)} variant="outline">
                Try Again
              </Button>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <Table className="w-full table-fixed">
                  <TableHeader>
                    <TableRow className="hover:bg-muted/50 border-b border-border bg-muted">
                      <TableHead className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider py-3.5 px-4 w-8" />
                      <TableHead className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider py-3.5 px-4 w-[13%] text-left">LRN</TableHead>
                      <TableHead className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider py-3.5 px-4 w-[26%] text-left">Learner Name</TableHead>
                      <TableHead className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider py-3.5 px-4 w-[15%] text-left">Grade / Section</TableHead>
                      <TableHead className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider py-3.5 px-4 w-[11%] text-left">Cycle</TableHead>
                      <TableHead className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider py-3.5 px-4 w-[22%] text-left">Failed Subjects</TableHead>
                      <TableHead className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider py-3.5 px-4 w-[13%] text-left">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {loading ? (
                      <LoadingSkeleton columnCount={7} rowCount={8} />
                    ) : paginated.length === 0 ? (
                      <EmptyState
                        columnCount={7}
                        title={search ? "No learners match your search" : "No open remedial cycles"}
                        hint={
                          search
                            ? "Try a different name or LRN"
                            : `No learner enrolled in ${selectedSY || "this school year"} has an open remedial cycle. CP learners appear here once their new-school-year enrollment is recorded.`
                        }
                        searchTerm={search || undefined}
                      />
                    ) : (
                      paginated.map((student) => {
                        const key = rowKey(student);
                        return (
                          <Fragment key={key}>
                            <RemedialStudentRow
                              student={student}
                              rowKey={key}
                              isExpanded={expandedId === key}
                              primaryColor={colors.primary}
                              onExpand={toggleExpand}
                            />
                            {expandedId === key && (
                              <RemedialExpandedPanel
                                student={student}
                                editMarks={editMarks}
                                saving={savingAndCompleting}
                                primaryColor={colors.primary}
                                onMarkChange={handleMarkChange}
                                computeRfg={computeRfg}
                                validate={canComplete}
                                onOpenConfirm={openConfirmDialog}
                              />
                            )}
                          </Fragment>
                        );
                      })
                    )}
                  </TableBody>
                </Table>
              </div>

              {/* Pagination */}
              {!loading && filtered.length > 0 && (
                <div className="border-t border-border px-6 py-3 flex items-center justify-between">
                  <div className="flex items-center gap-3 text-xs text-muted-foreground">
                    <span>
                      Showing {(page - 1) * limit + 1}–{Math.min(page * limit, filtered.length)} of{" "}
                      <span className="font-medium text-foreground">{filtered.length}</span> students
                    </span>
                  </div>

                  <div className="flex items-center gap-1">
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8"
                      disabled={page <= 1}
                      onClick={() => setPage(1)}
                      aria-label="First page"
                    >
                      <ChevronsLeft className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      aria-label="Previous page"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </Button>

                    <Button
                      variant="default"
                      size="sm"
                      className="h-8 w-8 text-xs font-bold"
                    >
                      {page}
                    </Button>

                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8"
                      disabled={page >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      aria-label="Next page"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8"
                      disabled={page >= totalPages}
                      onClick={() => setPage(totalPages)}
                      aria-label="Last page"
                    >
                      <ChevronsRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
      </>)}

      {/* History View */}
      {viewMode === "history" && (<>
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground">Filter:</span>
          <Select value={historyYearFilter} onValueChange={(v) => { if (v) { setHistoryYearFilter(v); setPage(1); } }}>
            <SelectTrigger className="w-36 h-8 rounded-lg text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Years</SelectItem>
              {schoolYears.map((sy) => (
                <SelectItem key={sy} value={sy}>{sy}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <RemedialHistoryTable
          items={historyItems}
          loading={historyLoading}
          page={page}
          limit={limit}
          meta={historyMeta}
          historyYearFilter={historyYearFilter}
          setPage={setPage}
        />
      </>)}

      {/* Save & Complete Confirmation Dialog */}
      <CompleteRemedialDialog
        student={confirmDialogStudent}
        conductedFrom={conductedFrom}
        conductedTo={conductedTo}
        pendingSubjects={dialogPendingSubjects}
        saving={savingAndCompleting}
        validation={dialogValidation}
        onOpenChange={(open) => { if (!open) closeConfirmDialog(); }}
        onConfirm={handleDialogConfirm}
      />
      <SyncProgressModal isOpen={syncModalOpen} onClose={() => { setSyncModalOpen(false); setSyncStatus("idle"); }} status={syncStatus} errorMessage={syncError} />
    </div>
  );
}
