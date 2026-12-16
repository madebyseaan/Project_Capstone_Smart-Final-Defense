import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CloudDownload,
  Info,
  Link2,
  Loader2,
  RefreshCw,
  Unlink,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/lib/toast";
import { gradesApi, type AimsDriftChange, type AimsScoresResponse } from "@/lib/api";
import { AimsUpdateDiff } from "./AimsUpdateDiff";

interface AimsLinkedPanelProps {
  classAssignmentId: string;
  selectedTerm: string;
  aimsData: AimsScoresResponse;
  isViewOnly: boolean;
  /** Open straight into the import step — used right after connecting a course. */
  initialView?: "manage" | "import";
  onChanged: () => void;
  onClose: () => void;
}

export function AimsLinkedPanel({ classAssignmentId, selectedTerm, aimsData, isViewOnly, initialView = "manage", onChanged, onClose }: AimsLinkedPanelProps) {
  const [view, setView] = useState<"manage" | "import" | "changes" | "disconnect">(initialView);
  const [importing, setImporting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [changes, setChanges] = useState<AimsDriftChange[]>([]);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [applyingChanges, setApplyingChanges] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [selectedAssessments, setSelectedAssessments] = useState<Set<string>>(
    () => {
      if (initialView !== "import") return new Set();
      const over = new Set(aimsData.overCapacityAssessmentIds ?? []);
      return new Set(
        (aimsData.assessments ?? [])
          .filter((a) => !over.has(a.assessmentId))
          .map((a) => a.assessmentId),
      );
    },
  );

  const course = aimsData.course;
  const assessments = useMemo(() => aimsData.assessments ?? [], [aimsData.assessments]);
  const unmatchedStudents = aimsData.unmatchedStudents ?? [];
  const warnings = aimsData.warnings ?? [];
  const aimsOffline = aimsData.aimsOffline ?? true;
  const lastSyncedAt = aimsData.lastSyncedAt;
  const weights = aimsData.weights;
  const capacity = aimsData.assessmentCapacity ?? { ww: 5, pt: 3 };
  const overCapacityIds = useMemo(
    () => new Set(aimsData.overCapacityAssessmentIds ?? []),
    [aimsData.overCapacityAssessmentIds],
  );

  const relativeSyncTime = useMemo(() => {
    if (!lastSyncedAt) return null;
    const diff = Date.now() - new Date(lastSyncedAt).getTime();
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
  }, [lastSyncedAt]);

  const openImportView = () => {
    setSelectedAssessments(
      new Set(
        assessments
          .filter((a) => !overCapacityIds.has(a.assessmentId))
          .map((a) => a.assessmentId),
      ),
    );
    setView("import");
  };

  const handleImport = async () => {
    setImporting(true);
    try {
      const res = await gradesApi.importAims(classAssignmentId, selectedTerm, Array.from(selectedAssessments));

      if (res.data.reason === "no_staging_rows") {
        toast.info("AIMS hasn't staged any scores yet — run Check for updates first.");
        setView("manage");
        return;
      }

      const { savedCount, skipped, overCapacity } = res.data;
      const parts = [`${savedCount} student(s) imported`];
      if (skipped.finalized > 0) parts.push(`${skipped.finalized} finalized (skipped)`);
      if (skipped.archived > 0) parts.push(`${skipped.archived} archived (skipped)`);
      if (skipped.notFound > 0) parts.push(`${skipped.notFound} not found (skipped)`);
      if (skipped.alreadyImported > 0) parts.push(`${skipped.alreadyImported} already imported`);
      if (res.data.qaSkippedOccupied > 0) parts.push(`${res.data.qaSkippedOccupied} QA kept (teacher score exists)`);
      if (overCapacity?.assessmentIds?.length) {
        parts.push(
          `${overCapacity.assessmentIds.length} didn't fit (WW max ${capacity.ww}, PT max ${capacity.pt})`,
        );
      }
      toast.success(parts.join(", "));
      onChanged();
      onClose();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to import AIMS scores");
    } finally {
      setImporting(false);
    }
  };

  const handleRefresh = async () => {
    setChecking(true);
    setView("changes");
    try {
      try {
        await gradesApi.syncAims(classAssignmentId);
      } catch {
        // AIMS offline or cooldown — still diff the last successful pull.
      }
      const res = await gradesApi.getAimsChanges(classAssignmentId, selectedTerm);
      setChanges(res.data.changes ?? []);
      setCheckedAt(res.data.checkedAt ?? null);
      if ((res.data.changes ?? []).length === 0) toast.info("No AIMS score changes");
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to check AIMS for changes");
    } finally {
      setChecking(false);
    }
  };

  const handleReviewPending = async () => {
    setChecking(true);
    setView("changes");
    try {
      const res = await gradesApi.getAimsChanges(classAssignmentId, selectedTerm);
      setChanges(res.data.changes ?? []);
      setCheckedAt(res.data.checkedAt ?? null);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to load AIMS changes");
    } finally {
      setChecking(false);
    }
  };

  const handleApplyChanges = async (selected: Array<{ studentId: string; assessmentId: string }>) => {
    setApplyingChanges(true);
    try {
      const res = await gradesApi.resyncAims(classAssignmentId, selectedTerm, selected);
      const { appliedCount, updatedStudents, skipped } = res.data;
      const parts = [`${appliedCount} score update(s) applied to ${updatedStudents} student(s)`];
      if (skipped.length > 0) parts.push(`${skipped.length} skipped`);
      toast.success(parts.join(", "));
      const refreshed = await gradesApi.getAimsChanges(classAssignmentId, selectedTerm);
      setChanges(refreshed.data.changes ?? []);
      setCheckedAt(refreshed.data.checkedAt ?? null);
      onChanged();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to apply AIMS updates");
    } finally {
      setApplyingChanges(false);
    }
  };

  const handleUnlink = async () => {
    setDisconnecting(true);
    try {
      await gradesApi.unlinkAims(classAssignmentId);
      toast.success("AIMS course disconnected");
      onChanged();
      onClose();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to disconnect AIMS course");
    } finally {
      setDisconnecting(false);
    }
  };

  const toggleAssessment = (id: string) => {
    setSelectedAssessments((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /** Assessments fully represented in the ledger (every learner's row imported). */
  const importedCount = useMemo(() => {
    if (assessments.length === 0) return 0;
    const rows = aimsData.rows ?? [];
    let done = 0;
    for (const assessment of assessments) {
      const scores = rows
        .map((row) => row.scores.find((s) => s.assessmentId === assessment.assessmentId))
        .filter((s): s is NonNullable<typeof s> => Boolean(s));
      if (scores.length > 0 && scores.every((s) => s.importedAt)) done += 1;
    }
    return done;
  }, [aimsData.rows, assessments]);

  const importPercent = assessments.length > 0 ? Math.round((importedCount / assessments.length) * 100) : 0;

  // ── Disconnect confirmation ────────────────────────────────────────
  if (view === "disconnect") {
    return (
      <>
        <DialogHeader className="pr-8">
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-destructive" aria-hidden="true" />
            Disconnect from AIMS?
          </DialogTitle>
          <DialogDescription>
            {course?.code ? (
              <>
                <span className="font-medium text-foreground">{course.code}</span> — {course.name} will be unlinked
                from this class record.
              </>
            ) : (
              "This AIMS course will be unlinked from this class record."
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-3 text-xs text-foreground">
          <p className="flex items-start gap-2">
            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
            Scores already imported stay in the ledger and keep counting toward grades.
          </p>
          <p className="flex items-start gap-2">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            No new AIMS scores will sync until you connect a course again.
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setView("manage")} disabled={disconnecting}>
            Keep connection
          </Button>
          <Button variant="destructive" onClick={handleUnlink} disabled={disconnecting} className="gap-1.5">
            {disconnecting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Unlink className="h-4 w-4" aria-hidden="true" />
            )}
            {disconnecting ? "Disconnecting…" : "Disconnect"}
          </Button>
        </DialogFooter>
      </>
    );
  }

  // ── Import view ────────────────────────────────────────────────────
  if (view === "import") {
    const selectable = assessments.filter((a) => !overCapacityIds.has(a.assessmentId));
    const allSelected =
      selectable.length > 0 && selectable.every((a) => selectedAssessments.has(a.assessmentId));

    return (
      <>
        <DialogHeader className="pr-8">
          <DialogTitle>Import AIMS scores</DialogTitle>
          <DialogDescription>
            Choose the assessments to pull into {selectedTerm}. Imported scores append as ledger columns —
            existing scores are never overwritten.
          </DialogDescription>
        </DialogHeader>

        {assessments.length > 0 && (
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-medium text-muted-foreground">
              {selectedAssessments.size} of {assessments.length} selected
            </p>
            <Button
              variant="ghost"
              size="xs"
              onClick={() =>
                setSelectedAssessments(
                  allSelected ? new Set() : new Set(selectable.map((a) => a.assessmentId)),
                )
              }
            >
              {allSelected ? "Clear all" : "Select all"}
            </Button>
          </div>
        )}

        <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
          {assessments.map((a) => {
            const isQA = a.category === "QA";
            const overCap = overCapacityIds.has(a.assessmentId);
            const checked = !overCap && selectedAssessments.has(a.assessmentId);
            const scoresFor = (aimsData.rows ?? [])
              .map((r) => r.scores.find((s) => s.assessmentId === a.assessmentId))
              .filter((s): s is NonNullable<typeof s> => Boolean(s));
            const hasImported = scoresFor.length > 0 && scoresFor.every((s) => s.importedAt);
            return (
              <label
                key={a.assessmentId}
                className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${
                  overCap
                    ? "cursor-not-allowed border-dashed border-border opacity-60"
                    : checked
                      ? "border-[var(--ledger-aims)]/50 bg-[var(--ledger-aims-bg)]/60"
                      : "border-border hover:bg-muted/50"
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={overCap}
                  onChange={() => toggleAssessment(a.assessmentId)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-border text-[var(--ledger-aims)] focus:ring-[var(--ledger-aims)]"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{a.title}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    <span
                      className={`font-semibold ${
                        a.category === "WW"
                          ? "text-[var(--ledger-ww)]"
                          : isQA
                            ? "text-[var(--ledger-ta)]"
                            : "text-[var(--ledger-pt)]"
                      }`}
                    >
                      {a.category}
                    </span>
                    <span aria-hidden="true"> · </span>
                    {a.type} · Max {a.maxPoints}
                  </p>
                  {isQA && !overCap && (
                    <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                      Imports to the TA column. Your own QA score is kept if you already entered one.
                    </p>
                  )}
                  {overCap && (
                    <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                      No free column — {a.category} is capped at {a.category === "WW" ? capacity.ww : capacity.pt}.
                      Remove a column to make room.
                    </p>
                  )}
                </div>
                {hasImported && !overCap && (
                  <span className="shrink-0 rounded-full bg-[var(--ledger-aims-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ledger-aims)]">
                    Imported
                  </span>
                )}
                {overCap && (
                  <span className="shrink-0 rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                    No column
                  </span>
                )}
              </label>
            );
          })}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setView("manage")} className="gap-1.5" disabled={importing}>
            <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back
          </Button>
          <Button
            onClick={handleImport}
            disabled={importing || selectedAssessments.size === 0}
            className="gap-1.5"
          >
            {importing ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <CloudDownload className="h-4 w-4" aria-hidden="true" />
            )}
            {importing
              ? "Importing…"
              : selectedAssessments.size > 0
                ? `Import ${selectedAssessments.size} assessment(s)`
                : "Import assessments"}
          </Button>
        </DialogFooter>
      </>
    );
  }

  // ── Changes view ───────────────────────────────────────────────────
  if (view === "changes") {
    return (
      <AimsUpdateDiff
        changes={changes}
        checkedAt={checkedAt}
        lastSyncedAt={lastSyncedAt}
        loading={checking}
        applying={applyingChanges}
        isViewOnly={isViewOnly}
        onCheckAgain={handleRefresh}
        onApply={handleApplyChanges}
        onBack={() => setView("manage")}
      />
    );
  }

  // ── Manage view ────────────────────────────────────────────────────
  return (
    <>
      <DialogHeader className="pr-8">
        <DialogTitle className="flex flex-wrap items-center gap-2">
          AIMS integration
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
              aimsOffline
                ? "border border-border bg-muted text-muted-foreground"
                : "border border-transparent bg-[var(--ledger-aims-bg)] text-[var(--ledger-aims)]"
            }`}
          >
            {aimsOffline ? "AIMS offline" : "Connected"}
          </span>
        </DialogTitle>
        <DialogDescription>
          {relativeSyncTime ? `Last score sync ${relativeSyncTime}.` : "No AIMS score sync yet."}{" "}
          Imported scores stay in sync with the SMS grade book.
        </DialogDescription>
      </DialogHeader>

      {course && (
        <div className="rounded-xl border border-[var(--ledger-aims)]/30 bg-[var(--ledger-aims-bg)]/50 p-3">
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--ledger-aims)]/30 bg-background">
              <Link2 className="h-4 w-4 text-[var(--ledger-aims)]" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-foreground">
                <span className="font-mono text-[11px] uppercase tracking-wide text-[var(--ledger-aims)]">
                  {course.code}
                </span>
                <span className="mx-1.5 text-muted-foreground" aria-hidden="true">
                  ·
                </span>
                {course.name}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {[course.subject, course.sectionName, course.schoolYear, course.gradeLevel]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {weights && (
                  <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                    WW {weights.ww}% · PT {weights.pt}%
                  </span>
                )}
                {assessments.length > 0 && (
                  <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                    {assessments.length} {assessments.length === 1 ? "assessment" : "assessments"}
                  </span>
                )}
                {unmatchedStudents.length > 0 && (
                  <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                    {unmatchedStudents.length} unmatched
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={handleRefresh}
          disabled={checking}
          className="h-8 flex-1 justify-start gap-1.5"
        >
          {checking ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          Check for updates
        </Button>
        <Button
          size="sm"
          onClick={openImportView}
          disabled={isViewOnly || assessments.length === 0}
          className="h-8 gap-1.5"
          title={assessments.length === 0 ? "No AIMS assessments available yet" : "Import scores into the ledger"}
        >
          <CloudDownload className="h-3.5 w-3.5" aria-hidden="true" />
          Import to ledger
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setView("disconnect")}
          disabled={isViewOnly}
          className="h-8 gap-1.5 text-muted-foreground hover:text-destructive"
        >
          <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
          Disconnect
        </Button>
      </div>

      {overCapacityIds.size > 0 && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-300/50 bg-amber-50/60 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-xs font-semibold text-foreground">
              {overCapacityIds.size} {overCapacityIds.size === 1 ? "assessment" : "assessments"} don't fit the ledger
            </p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
              WW is capped at {capacity.ww} columns and PT at {capacity.pt}. Remove a column, then import again —
              these stay pending until they have a column.
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {assessments
                .filter((a) => overCapacityIds.has(a.assessmentId))
                .slice(0, 6)
                .map((a) => (
                  <span
                    key={a.assessmentId}
                    className="rounded-full bg-background px-2 py-0.5 text-[10px] font-medium text-foreground"
                  >
                    {a.title}
                  </span>
                ))}
            </div>
          </div>
        </div>
      )}

      {assessments.length === 0 && (
        <div className="rounded-xl border border-border bg-muted/40 p-3">
          <p className="text-xs font-semibold text-foreground">Nothing to import yet</p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
            AIMS hasn't returned any assessments for {selectedTerm}. Check for updates once scores are posted in
            AIMS — imported scores land in the WW, PT, and TA columns.
          </p>
        </div>
      )}

      {(aimsData.pendingUpdates ?? 0) > 0 && (
        <div className="flex items-start gap-2.5 rounded-xl border border-[var(--ledger-aims)]/40 bg-[var(--ledger-aims-bg)] p-3">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ledger-aims)]" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-foreground">
              {aimsData.pendingUpdates} imported score(s) changed in AIMS
            </p>
            <p className="text-[11px] text-muted-foreground">
              Review the previous and new score for each learner before applying.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={handleReviewPending} disabled={checking} className="shrink-0">
            Review
          </Button>
        </div>
      )}

      {warnings.length > 0 && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-300/50 bg-amber-50/60 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" aria-hidden="true" />
          <div className="space-y-1">
            {warnings.map((w, i) => (
              <p key={i} className="text-xs leading-relaxed text-foreground">
                {w}
              </p>
            ))}
          </div>
        </div>
      )}

      {unmatchedStudents.length > 0 && (
        <div className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/40 p-3">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div>
            <p className="text-xs font-semibold text-foreground">
              {unmatchedStudents.length} learner(s) could not be matched
            </p>
            <p className="text-[11px] text-muted-foreground">EnrollPro backfill pending — these scores stay in AIMS only.</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {unmatchedStudents.slice(0, 5).map((u, idx) => (
                <span
                  key={u.enrollproId ?? `${u.studentName}-${idx}`}
                  className="rounded-full bg-background px-2 py-0.5 text-[10px] font-medium text-foreground"
                >
                  {u.studentName} ({u.enrollproId != null ? `EP #${u.enrollproId}` : "no EP ID"})
                </span>
              ))}
              {unmatchedStudents.length > 5 && (
                <span className="rounded-full bg-background px-2 py-0.5 text-[10px] font-medium text-foreground">
                  +{unmatchedStudents.length - 5} more
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {assessments.length > 0 && (
        <div className="rounded-xl border border-border bg-muted/30 p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-foreground">Assessments in the ledger</span>
            <span className="font-semibold tabular-nums text-foreground">
              {importedCount}/{assessments.length}
            </span>
          </div>
          <div
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-border"
            role="progressbar"
            aria-valuenow={importPercent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="AIMS assessments imported"
          >
            <div className="h-full rounded-full bg-[var(--ledger-aims)]" style={{ width: `${importPercent}%` }} />
          </div>
          <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <Info className="h-3 w-3 shrink-0" aria-hidden="true" />
            {importedCount < assessments.length
              ? `${assessments.length - importedCount} assessment(s) still to import — grades won't include them yet.`
              : "Every AIMS assessment is imported into this term."}
          </p>
        </div>
      )}
    </>
  );
}
