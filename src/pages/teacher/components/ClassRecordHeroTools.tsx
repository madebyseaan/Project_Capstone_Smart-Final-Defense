import { useEffect, useState } from "react";
import { Link2, FileDown, FileUp, Loader2, Check, CloudDownload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { downloadBlobResponse } from "@/lib/download";
import { gradesApi, type AimsScoresResponse } from "@/lib/api";
import { AimsLinkForm, type AimsClassContext } from "./AimsLinkForm";
import { AimsLinkedPanel } from "./AimsLinkedPanel";
import { ExcelExchangePanel } from "./ExcelExchangePanel";

interface ClassRecordHeroToolsProps {
  classAssignmentId: string;
  selectedTerm: string;
  aimsData: AimsScoresResponse | null;
  isViewOnly: boolean;
  /** Invalidate class-record + aims queries after a successful tool action */
  onChanged: () => void;
  /** Persist pending unsaved scores before a class-wide action (imports) */
  beforeImport?: () => Promise<void>;
  /** Auto-open the AIMS dialog (e.g. from the ?connect=aims query param) */
  openLinkDialogSignal?: number;
  /** Class identity shown in the link dialog so teachers can verify the match */
  classContext?: AimsClassContext;
}

export function ClassRecordHeroTools({
  classAssignmentId,
  selectedTerm,
  aimsData,
  isViewOnly,
  onChanged,
  beforeImport,
  openLinkDialogSignal = 0,
  classContext,
}: ClassRecordHeroToolsProps) {
  const [aimsOpen, setAimsOpen] = useState(false);
  const [aimsInitialView, setAimsInitialView] = useState<"manage" | "import">("manage");
  const [awaitingLinkedData, setAwaitingLinkedData] = useState(false);
  const [excelOpen, setExcelOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const linked = aimsData?.linked ?? false;
  const courseCode = aimsData?.course?.code;
  const pendingUpdates = aimsData?.pendingUpdates ?? 0;

  /** Assessments still needed by at least one learner — derived server-side from the ledger. */
  const pendingImportCount = aimsData?.pendingAssessmentCount ?? 0;

  /** Connected, editable, and there is still something to pull in — the button should say so. */
  const needsImport = linked && !isViewOnly && pendingImportCount > 0;

  // The class data refreshes right after connecting; hold the dialog instead of
  // flashing the course picker again.
  useEffect(() => {
    if (awaitingLinkedData && linked) setAwaitingLinkedData(false);
  }, [awaitingLinkedData, linked]);

  // Safety net: never trap the dialog in the "preparing import" state.
  useEffect(() => {
    if (!awaitingLinkedData) return;
    const timer = window.setTimeout(() => setAwaitingLinkedData(false), 20000);
    return () => window.clearTimeout(timer);
  }, [awaitingLinkedData]);

  // Auto-open the AIMS dialog when signalled from outside
  useEffect(() => {
    if (openLinkDialogSignal > 0) {
      setAimsInitialView("manage");
      setAimsOpen(true);
    }
  }, [openLinkDialogSignal]);

  const openAims = () => {
    setAimsInitialView(needsImport ? "import" : "manage");
    setAimsOpen(true);
  };

  const handleDownload = async () => {
    setDownloading(true);
    try {
      const res = await gradesApi.ecrExport(classAssignmentId, selectedTerm);
      downloadBlobResponse(res, `E-Class-Record-${selectedTerm}.xlsx`);
      toast.success("Official E-Class-Record downloaded — it opens pre-filled with your roster.");
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to download E-Class-Record");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={openAims}
        title={
          needsImport
            ? `${pendingImportCount} AIMS ${pendingImportCount === 1 ? "assessment" : "assessments"} ready for ${selectedTerm} — import them into the ledger`
            : linked
              ? pendingUpdates > 0
                ? `${pendingUpdates} AIMS score update(s) ready for review`
                : "Manage AIMS LMS connection"
              : "Connect an AIMS LMS course"
        }
        aria-label={
          needsImport ? `Import ${pendingImportCount} AIMS assessment(s)` : linked ? "Manage AIMS connection" : "Connect AIMS"
        }
        className={cn(
          "relative h-12 gap-1.5 rounded-xl border text-[0.8rem] font-semibold shadow-xs lg:h-8 lg:rounded-lg lg:text-[11px]",
          linked
            ? "bg-[var(--ledger-aims-bg)] text-[var(--ledger-aims)] border-[var(--ledger-aims)] hover:bg-[var(--ledger-aims-bg)]"
            : "border-border bg-background text-muted-foreground hover:bg-muted"
        )}
      >
        {needsImport ? (
          <CloudDownload className="w-3.5 h-3.5" />
        ) : linked ? (
          <Check className="w-3.5 h-3.5" />
        ) : (
          <Link2 className="w-3.5 h-3.5 text-[var(--ledger-aims)]" />
        )}
        <span className="sm:hidden">{needsImport ? "Import" : "AIMS"}</span>
        <span className="hidden sm:inline">
          {needsImport
            ? "Import AIMS scores"
            : linked
              ? `AIMS${courseCode ? `: ${courseCode}` : " Connected"}`
              : "Connect AIMS"}
        </span>
        {linked && pendingUpdates > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[1.1rem] h-[1.1rem] px-1 rounded-full bg-[var(--ledger-aims)] text-white text-[10px] font-bold flex items-center justify-center">
            {pendingUpdates > 9 ? "9+" : pendingUpdates}
          </span>
        )}
      </Button>

      <Button
        variant="outline"
        size="sm"
        onClick={handleDownload}
        disabled={downloading}
        title="Download the official DepEd E-Class-Record pre-filled with your roster"
        aria-label="Download pre-filled Excel"
        className="h-12 gap-1.5 rounded-xl border border-border bg-background text-[0.8rem] font-semibold text-muted-foreground shadow-xs hover:bg-muted lg:h-8 lg:rounded-lg lg:text-[11px]"
      >
        {downloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileDown className="w-3.5 h-3.5 text-emerald-600" />}
        <span className="sm:hidden">Excel</span>
        <span className="hidden sm:inline">Download pre-filled Excel</span>
      </Button>

      <Button
        variant="outline"
        size="sm"
        onClick={() => setExcelOpen(true)}
        disabled={isViewOnly}
        title={isViewOnly ? "Read-only — importing is disabled" : "Import a filled E-Class-Record"}
        aria-label="Import filled Excel"
        className="h-12 gap-1.5 rounded-xl border border-border bg-background text-[0.8rem] font-semibold text-muted-foreground shadow-xs hover:bg-muted disabled:opacity-50 lg:h-8 lg:rounded-lg lg:text-[11px]"
      >
        <FileUp className="w-3.5 h-3.5 text-primary" />
        <span className="sm:hidden">Import</span>
        <span className="hidden sm:inline">Import filled Excel</span>
      </Button>

      {/* AIMS LMS manager — one dialog, no nesting (link form XOR manager) */}
      <Dialog open={aimsOpen} onOpenChange={setAimsOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          {awaitingLinkedData && !linked ? (
            <>
              <DialogHeader className="pr-8">
                <DialogTitle>AIMS integration</DialogTitle>
                <DialogDescription>Course connected. Preparing the score import…</DialogDescription>
              </DialogHeader>
              <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground" aria-live="polite">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                Loading AIMS status
              </div>
            </>
          ) : !aimsData ? (
            <>
              <DialogHeader className="pr-8">
                <DialogTitle>AIMS integration</DialogTitle>
                <DialogDescription>Checking the AIMS connection for this class record…</DialogDescription>
              </DialogHeader>
              <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground" aria-live="polite">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                Loading AIMS status
              </div>
            </>
          ) : linked ? (
            <AimsLinkedPanel
              classAssignmentId={classAssignmentId}
              selectedTerm={selectedTerm}
              aimsData={aimsData}
              isViewOnly={isViewOnly}
              initialView={aimsInitialView === "import" && needsImport ? "import" : "manage"}
              onChanged={onChanged}
              onClose={() => {
                setAimsOpen(false);
                setAwaitingLinkedData(false);
              }}
            />
          ) : (
            <AimsLinkForm
              classAssignmentId={classAssignmentId}
              classContext={classContext}
              onConnected={() => {
                // Stay in the dialog and move to the import step — connecting
                // without importing leaves the ledger empty and dead-ends the teacher.
                setAimsInitialView("import");
                setAwaitingLinkedData(true);
                onChanged();
              }}
              onCancel={() => setAimsOpen(false)}
            />
          )}
        </DialogContent>
      </Dialog>

      {/* DepEd E-Class-Record Excel exchange */}
      <Dialog open={excelOpen} onOpenChange={setExcelOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Official E-Class-Record</DialogTitle>
          </DialogHeader>
          <ExcelExchangePanel
            classAssignmentId={classAssignmentId}
            selectedTerm={selectedTerm}
            isViewOnly={isViewOnly}
            autoStartImport={excelOpen}
            beforeImport={beforeImport}
            onImported={() => {
              onChanged();
              setExcelOpen(false);
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
