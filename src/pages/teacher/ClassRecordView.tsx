import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { Loader2, AlertTriangle } from "lucide-react";
import { gradesApi, publicSettingsApi, type ClassRecord, type ScoreItem, type TermLabels } from "@/lib/api";
import { ClassRecordTable } from "./components/ClassRecordTable";
import { ClassRecordMobileList } from "./components/ClassRecordMobileList";
import { GradeEditModal } from "./components/GradeEditModal";
import { GradeStatusBanner } from "@/components/GradeStatusBanner";
import { ClassRecordHero } from "./components/ClassRecordHero";
import MobileClassRecordHero from "./components/MobileClassRecordHero";
import { ClassRecordTour } from "./components/ClassRecordTour";
import { EditRequestModal } from "./components/EditRequestModal";
import { AssessmentHeader } from "./components/AssessmentHeader";
import RotationBanner from "./components/RotationBanner";
import { useTheme } from "@/contexts/ThemeContext";
import { toast } from "@/lib/toast";
import { executeHpsUpdate, executeRemoveTask, executeScoreUpdate, prepareScoreEdit, applyScoreEditToRecord, type ScoreEdit, type ScoreEditContext } from "./components/classRecordActions";
import { getDisplayFinalGrade as computeDisplayFinalGrade, getMobileDraftKey, getScoreFromGrade as computeScoreFromGrade } from "./components/classRecordMobileUtils";
import { taskLimitFor } from "./components/classRecordLimits";
import { getGradeColor, EXAM_SUB_TESTS } from "@/lib/gradeMath";
import { useClassRecordQuery, useTransmutationTable } from "./hooks/useClassRecord";
import { useEditAccess } from "./hooks/useEditAccess";
import { useAssessmentMeta } from "./hooks/useAssessmentMeta";
import { useMobileEditor } from "./hooks/useMobileEditor";
import { useStickyLayout } from "./hooks/useStickyLayout";
import { useAimsData } from "./hooks/useAimsData";
import { useScoreWriteQueue } from "./hooks/useScoreWriteQueue";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { ClassRecordHeroTools } from "./components/ClassRecordHeroTools";
import { ClassDescriptorFooter } from "./components/ClassDescriptorFooter";
import MobileClassDescriptor from "./components/MobileClassDescriptor";
import { InheritedGradesNotice } from "./components/InheritedGradesNotice";
import { CoverStatusBanner, CoveringBanner, CoverActivityNote } from "@/components/CoverStatus";
import { MobileWarningDialog } from "./components/MobileWarningDialog";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";

export default function ClassRecordView() {
  const { classAssignmentId } = useParams();
  const { colors } = useTheme();
  const queryClient = useQueryClient();

  const userName = useMemo(() => {
    try {
      const u = JSON.parse(sessionStorage.getItem("user_teacher") || sessionStorage.getItem("user") || "{}");
      return `${u.firstName || ""} ${u.lastName || ""}`.trim() || "—";
    } catch { return "—"; }
  }, []);

  const [searchParams] = useSearchParams();
  const requestedTermParam = searchParams.get("term");
  const requestedTerm = requestedTermParam === "T1" || requestedTermParam === "T2" || requestedTermParam === "T3"
    ? requestedTermParam
    : null;
  const [selectedTerm, setSelectedTerm] = useState(requestedTerm ?? "T1");
  const [termInitialized, setTermInitialized] = useState(false);
  const [showAssessmentDetails, setShowAssessmentDetails] = useState(false);
  const [termLabels, setTermLabels] = useState<TermLabels>({ T1: "Term 1", T2: "Term 2", T3: "Term 3" });
  const [invalidCells, setInvalidCells] = useState<Record<string, string>>({});
  const [isTourOpen, setIsTourOpen] = useState(false);
  const [showMobileWarning, setShowMobileWarning] = useState(false);
  const [separateByGender, setSeparateByGender] = useState(false);
  const [endWindowOpen, setEndWindowOpen] = useState(false);
  const [endingWindow, setEndingWindow] = useState(false);

  // Toast wrappers for hooks that expect setError/setSuccess
  const setError = useCallback((msg: string | null) => { if (msg) toast.error(msg); }, []) as React.Dispatch<React.SetStateAction<string | null>>;
  const setSuccess = useCallback((msg: string | null) => { if (msg) toast.success(msg); }, []) as React.Dispatch<React.SetStateAction<string | null>>;

  // React Query hooks
  const classRecordQuery = useClassRecordQuery(classAssignmentId, selectedTerm);
  const transmutationQuery = useTransmutationTable();

  const classRecord = classRecordQuery.data?.classRecord ?? [];
  const inheritedGrades = classRecordQuery.data?.inheritedGrades ?? [];

  // Merge inherited stubs into classRecord for display + save base
  const mergedRecords = useMemo(() => {
    if (inheritedGrades.length === 0) return classRecord;
    const stubs = inheritedGrades.filter(
      (ig) => ig.term === selectedTerm && !classRecord.some((r) => r.student.id === ig.studentId && r.grades.some((g) => g.term === selectedTerm))
    );
    if (stubs.length === 0) return classRecord;
    return classRecord.map((r) => {
      const stub = stubs.find((s) => s.studentId === r.student.id);
      if (!stub) return r;
      const { studentId, classAssignmentId: _caid, inheritedFrom, ...gradeFields } = stub as any;
      return { ...r, grades: [...r.grades, { ...gradeFields, id: `inherited-${studentId}-${stub.term}`, studentId, classAssignmentId: _caid, term: stub.term, inheritedFrom }] };
    });
  }, [classRecord, inheritedGrades, selectedTerm]);

  const rawClassRecordRef = useRef(classRecord);
  useEffect(() => { rawClassRecordRef.current = classRecord; }, [classRecord]);
  const classRecordRef = useRef(mergedRecords);
  useEffect(() => { classRecordRef.current = mergedRecords; }, [mergedRecords]);
  const inheritedGradesRef = useRef(inheritedGrades);
  useEffect(() => { inheritedGradesRef.current = inheritedGrades; }, [inheritedGrades]);
  const classAssignment = classRecordQuery.data?.classAssignment ?? null;
  const effectiveWeights = classRecordQuery.data?.effectiveWeights ?? null;
  const currentTerm = classRecordQuery.data?.currentTerm ?? "T1";
  const termDates = classRecordQuery.data?.termDates ?? null;
  const gradeLock = classRecordQuery.data?.gradeLock ?? false;
  const gradingMode = classRecordQuery.data?.gradingMode ?? "TRANSMUTED";
  const loading = classRecordQuery.isLoading;
  const transmutationTable = transmutationQuery.data ?? [];
  const inheritedFromTeachers = classRecordQuery.data?.inheritedFromTeachers ?? [];
  const successorTeacherName = classRecordQuery.data?.successorTeacherName ?? null;
  const cover = classRecordQuery.data?.cover ?? null;
  const coveringFor = (classRecordQuery.data as any)?.coveringFor ?? null;
  const coverActivity = (classRecordQuery.data as any)?.coverActivity ?? [];
  const rotationSiblings = classRecordQuery.data?.rotationSiblings ?? null;

  const lockedTerm = classAssignment?.subject?.rotationTermRank ? `T${classAssignment.subject.rotationTermRank}` : null;
  const termOrder: Record<string, number> = { T1: 1, T2: 2, T3: 3 };
  const isPastTerm = currentTerm && termOrder[selectedTerm] < termOrder[currentTerm];
  const isArchivedAssignment = classAssignment?.isActive === false;
  const isTransferredAssignment = isArchivedAssignment && classAssignment?.archivedReason === 'ATLAS_REASSIGNED';

  // setClassRecord wrapper for action functions — injects inherited seeds before optimistic updates
  const setClassRecord = useCallback((updater: React.SetStateAction<ClassRecord[]>) => {
    queryClient.setQueryData(["class-record", classAssignmentId, selectedTerm], (old: any) => {
      if (!old) return old;
      let base = old.classRecord as ClassRecord[];
      const igs = (old.inheritedGrades ?? []) as any[];
      if (igs.length > 0) {
        const existingKeys = new Set(base.flatMap((r: ClassRecord) => r.grades.filter((g) => g.term === selectedTerm).map((g: any) => `${r.student.id}:${g.term}`)));
        const stubs = igs.filter((ig: any) => ig.term === selectedTerm && !existingKeys.has(`${ig.studentId}:${ig.term}`));
        if (stubs.length > 0) {
          base = base.map((r: ClassRecord) => {
            const stub = stubs.find((s: any) => s.studentId === r.student.id);
            if (!stub) return r;
            const { studentId, classAssignmentId: _caid, inheritedFrom, ...gradeFields } = stub;
            return { ...r, grades: [...r.grades, { ...gradeFields, id: `inherited-${studentId}-${stub.term}`, studentId, classAssignmentId: _caid, term: stub.term, inheritedFrom }] };
          });
        }
      }
      return { ...old, classRecord: typeof updater === "function" ? updater(base) : updater };
    });
  }, [queryClient, classAssignmentId, selectedTerm]);

  const fetchClassRecord = useCallback(async () => { await classRecordQuery.refetch(); }, [classRecordQuery.refetch]);

  // Term initialization (F9 fix)
  useEffect(() => {
    if (!termInitialized && classRecordQuery.data?.currentTerm) {
      setTermInitialized(true);
      const forcedTerm = classAssignment?.subject?.rotationTermRank ? `T${classAssignment.subject.rotationTermRank}` : null;
      const termToSet = forcedTerm ?? requestedTerm ?? classRecordQuery.data.currentTerm;
      if (termToSet !== selectedTerm) setSelectedTerm(termToSet);
    }
  }, [termInitialized, classRecordQuery.data?.currentTerm, classAssignment?.subject?.rotationTermRank, requestedTerm, selectedTerm]);

  // Term labels via React Query (shared cache, staleTime prevents refetches)
  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: async () => {
      const res = await publicSettingsApi.getSettings();
      return res.data;
    },
    staleTime: 5 * 60_000,
  });
  useEffect(() => {
    if (settingsQuery.data?.termLabels) setTermLabels(settingsQuery.data.termLabels);
  }, [settingsQuery.data]);

  // Active correction windows unfinalize rows to DRAFT. A finalized term is
  // therefore derived from the raw current assignment rows, not inherited ones.
  const isTermFinalized = useMemo(
    () =>
      (classRecordQuery.data?.classRecord ?? []).some((record) =>
        record.grades.some((grade) => grade.term === selectedTerm && grade.status === "FINALIZED"),
      ),
    [classRecordQuery.data, selectedTerm],
  );

  // Edit access hook — archived assignments are always read-only
  const editAccessRaw = useEditAccess({
    isPastTerm: !!isPastTerm,
    locks: classRecordQuery.data?.locks ?? null,
    selectedTerm,
    isTermFinalized,
    classAssignmentId,
  });
  const editAccess = isArchivedAssignment
    ? { ...editAccessRaw, isViewOnly: true }
    : editAccessRaw;

  const handleEndCorrectionWindow = useCallback(async () => {
    if (!editAccess.windowRequestId) return;
    setEndingWindow(true);
    try {
      const res = await gradesApi.endEditWindow(editAccess.windowRequestId);
      toast.success(res.data.message);
      setEndWindowOpen(false);
      editAccess.refreshEditRequests();
      await fetchClassRecord();
    } catch (err: unknown) {
      const message =
        typeof err === "object" && err !== null && "response" in err
          ? (err as { response?: { data?: { message?: string } } }).response?.data?.message
          : undefined;
      toast.error(message || "Failed to end the correction session.");
    } finally {
      setEndingWindow(false);
    }
  }, [editAccess.windowRequestId, editAccess.refreshEditRequests, fetchClassRecord]);

  // Assessment meta hook
  const metaHook = useAssessmentMeta({
    classRecord: mergedRecords, selectedTerm, classAssignmentId,
    setSuccess, setError, fetchClassRecord, isViewOnly: editAccess.isViewOnly,
  });

  // HPS data
  const hpsData = useMemo(() => {
    const wwScores: ScoreItem[] = Array.from({ length: metaHook.wwCount }, (_, i) => ({ name: `WW ${i + 1}`, score: 0, maxScore: 0 }));
    const ptScores: ScoreItem[] = Array.from({ length: metaHook.ptCount }, (_, i) => ({ name: `PT ${i + 1}`, score: 0, maxScore: 0 }));
    let qaMax = 0;
    const examMaxes = EXAM_SUB_TESTS.map(() => 0);
    mergedRecords.forEach((record) => {
      const grade = record.grades.find((g) => g.term === selectedTerm);
      if (!grade) return;
      (grade.writtenWorkScores || []).forEach((item: any, i: number) => { if (i < wwScores.length) wwScores[i].maxScore = Math.max(wwScores[i].maxScore || 0, Number(item.maxScore) || 0); });
      (grade.perfTaskScores || []).forEach((item: any, i: number) => { if (i < ptScores.length) ptScores[i].maxScore = Math.max(ptScores[i].maxScore || 0, Number(item.maxScore) || 0); });
      (grade.examScores || []).forEach((item: any, i: number) => { if (i < examMaxes.length) examMaxes[i] = Math.max(examMaxes[i], Number(item.maxScore) || 0); });
      qaMax = Math.max(qaMax, Number(grade.quarterlyAssessMax) || 0);
    });
    const examMaxesFinal = EXAM_SUB_TESTS.map((sub, i) => examMaxes[i] > 0 ? examMaxes[i] : sub.defaultMax);
    return { wwScores, ptScores, qaMax: qaMax || 100, examMaxes: examMaxesFinal };
  }, [mergedRecords, selectedTerm, metaHook.wwCount, metaHook.ptCount]);

  const hpsDataRef = useRef(hpsData);
  useEffect(() => { hpsDataRef.current = hpsData; }, [hpsData]);

  const getCellKey = useCallback((sid: string, cat: "WW" | "PT" | "QA" | "EX", idx: number) => `${sid}:${cat}:${idx}`, []);
  const getMaxForCell = useCallback((cat: "WW" | "PT" | "QA" | "EX", idx: number): number => {
    const h = hpsDataRef.current;
    if (cat === "WW") return Number(h.wwScores[idx]?.maxScore ?? 0);
    if (cat === "PT") return Number(h.ptScores[idx]?.maxScore ?? 0);
    if (cat === "EX") return Number(h.examMaxes[idx] ?? 0);
    return Number(h.qaMax ?? 0);
  }, []);
  const isCellInvalid = useCallback((sid: string, cat: "WW" | "PT" | "QA" | "EX", idx: number) => invalidCells[getCellKey(sid, cat, idx)], [invalidCells, getCellKey]);

  const scoreQueueEnabled = useMemo(() => {
    try { return localStorage.getItem("smart:scoreQueue") !== "off"; } catch { return true; }
  }, []);

  const scoreQueue = useScoreWriteQueue({
    classAssignmentId,
    selectedTerm,
    queryClient,
    qaMeta: metaHook.qaMeta,
    applyMetaToScores: metaHook.applyMetaToScores,
    onError: (msg) => setError(msg),
    refetch: fetchClassRecord,
  });
  const scoreQueueRef = useRef(scoreQueue);
  useEffect(() => { scoreQueueRef.current = scoreQueue; }, [scoreQueue]);
  const flushPendingScores = useCallback(() => scoreQueueRef.current.flushNow(), []);

  const handleScoreUpdate = useCallback(async (studentId: string, category: "WW" | "PT" | "QA" | "EX", index: number, newValue: number | "A" | "E") => {
    if (editAccess.isViewOnly || !classAssignmentId) return;

    if (!scoreQueueEnabled) {
      await executeScoreUpdate({ classAssignmentId, classRecord: classRecordRef.current, selectedTerm, studentId, category, index, newValue, qaMeta: metaHook.qaMeta, getCellKey, getMaxForCell, applyMetaToScores: metaHook.applyMetaToScores, setClassRecord, setInvalidCells, setError, fetchClassRecord, isViewOnly: editAccess.isViewOnly });
      return;
    }

    const key = getCellKey(studentId, category, index);
    const maxAllowed = getMaxForCell(category, index);
    const edit: ScoreEdit = { studentId, category, index, newValue };

    const prepared = prepareScoreEdit({ classRecord: classRecordRef.current, selectedTerm, edit, maxAllowed });
    if (prepared.error) {
      setInvalidCells((prev) => ({ ...prev, [key]: prepared.error as string }));
      setError(prepared.error);
      return;
    }
    setInvalidCells((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    if (prepared.noop) return;

    const ctx: ScoreEditContext = { classAssignmentId, selectedTerm, qaMeta: metaHook.qaMeta, applyMetaToScores: metaHook.applyMetaToScores };
    setClassRecord((prev) => prev.map((r) => (r.student.id === studentId ? applyScoreEditToRecord(r, edit, ctx) : r)));
    scoreQueueRef.current.enqueue(edit);
  }, [editAccess.isViewOnly, classAssignmentId, selectedTerm, scoreQueueEnabled, metaHook.qaMeta, metaHook.applyMetaToScores, getCellKey, getMaxForCell, fetchClassRecord]);

  const handleHpsUpdate = useCallback(async (category: "WW" | "PT" | "QA" | "EX", index: number, newMax: number) => {
    if (editAccess.isViewOnly) return;
    await flushPendingScores();
    await executeHpsUpdate({ classAssignmentId, classRecord: classRecordRef.current, selectedTerm, category, index, newMax, qaMeta: metaHook.qaMeta, applyMetaToScores: metaHook.applyMetaToScores, setClassRecord, setError, setSuccess, fetchClassRecord, isViewOnly: editAccess.isViewOnly });
  }, [editAccess.isViewOnly, classAssignmentId, selectedTerm, metaHook.qaMeta, metaHook.applyMetaToScores, fetchClassRecord, flushPendingScores]);

  const addTask = useCallback((category: "WW" | "PT") => {
    if (editAccess.isViewOnly) return;
    const count = category === "WW" ? metaHook.wwCount : metaHook.ptCount;
    if (count >= taskLimitFor(category)) return;
    metaHook.addTask(category);
    handleHpsUpdate(category, count, 10);
  }, [editAccess.isViewOnly, metaHook, handleHpsUpdate]);

  const removeTask = useCallback(async (category: "WW" | "PT") => {
    if (editAccess.isViewOnly) return;
    await flushPendingScores();
    await executeRemoveTask({ classAssignmentId, classRecord: classRecordRef.current, selectedTerm, category, wwCount: metaHook.wwCount, ptCount: metaHook.ptCount, qaMeta: metaHook.qaMeta, applyMetaToScores: metaHook.applyMetaToScores, setClassRecord, setWwMeta: metaHook.setWwMeta, setPtMeta: metaHook.setPtMeta, setSuccess, setError, fetchClassRecord, isViewOnly: editAccess.isViewOnly });
  }, [editAccess.isViewOnly, classAssignmentId, selectedTerm, metaHook.wwCount, metaHook.ptCount, metaHook.qaMeta, metaHook.applyMetaToScores, metaHook.setWwMeta, metaHook.setPtMeta, fetchClassRecord, flushPendingScores]);

  const sortedRecords = useMemo(() => [...mergedRecords].sort((a, b) => `${a.student.lastName}, ${a.student.firstName}`.localeCompare(`${b.student.lastName}, ${b.student.firstName}`)), [mergedRecords]);
  const maleRecords = useMemo(() => sortedRecords.filter((r) => r.student.gender?.toLowerCase() === "male"), [sortedRecords]);
  const femaleRecords = useMemo(() => sortedRecords.filter((r) => r.student.gender?.toLowerCase() === "female"), [sortedRecords]);

  const activeWeights = useMemo(() => ({ ww: effectiveWeights?.ww ?? classAssignment?.subject?.writtenWorkWeight ?? 0, pt: effectiveWeights?.pt ?? classAssignment?.subject?.perfTaskWeight ?? 0, qa: effectiveWeights?.qa ?? classAssignment?.subject?.quarterlyAssessWeight ?? 0 }), [effectiveWeights, classAssignment]);
  const getDisplayFinalGrade = useCallback((record: ClassRecord) => computeDisplayFinalGrade(record, selectedTerm, activeWeights, transmutationTable, gradingMode), [selectedTerm, activeWeights, transmutationTable, gradingMode]);
  const stats = useMemo(() => {
    if (mergedRecords.length === 0) return null;
    const grades = mergedRecords.map((r) => getDisplayFinalGrade(r)).filter((g): g is number => g != null);
    if (grades.length === 0) return { avg: 0, passed: 0, total: mergedRecords.length, highest: 0, lowest: 0 };
    return { avg: grades.reduce((a, b) => a + b, 0) / grades.length, passed: grades.filter((g) => g >= 75).length, total: mergedRecords.length, highest: Math.max(...grades), lowest: Math.min(...grades) };
  }, [mergedRecords, getDisplayFinalGrade]);

  // Mobile editor hook
  const mobileEditor = useMobileEditor({ sortedRecords, selectedTerm, wwCount: metaHook.wwCount, ptCount: metaHook.ptCount, getMaxForCell, getCellKey, handleScoreUpdate, setInvalidCells, setError, isViewOnly: editAccess.isViewOnly });

  const mobileEditorIndex = useMemo(
    () => sortedRecords.findIndex((r) => r.student.id === mobileEditor.mobileEditorStudentId),
    [sortedRecords, mobileEditor.mobileEditorStudentId],
  );

  const { setMobileEditorStudentId, setMobileScoreDraft } = mobileEditor;

  const navigateMobileStudent = useCallback((direction: "prev" | "next") => {
    if (mobileEditorIndex < 0) return;
    const next = sortedRecords[mobileEditorIndex + (direction === "next" ? 1 : -1)];
    if (!next) return;
    void flushPendingScores();
    setMobileEditorStudentId(next.student.id);
    setMobileScoreDraft({});
  }, [mobileEditorIndex, sortedRecords, setMobileEditorStudentId, setMobileScoreDraft, flushPendingScores]);

  // Sticky layout hook
  const layout = useStickyLayout({ classAssignmentId, showAssessmentDetails, selectedColumn: metaHook.selectedColumn });

  const isDesktop = useMediaQuery("(min-width: 1024px)");

  // AIMS integration
  const {
    aimsQuery,
    aimsData,
    aimsAssessments,
    aimsAllAssessments,
    aimsByStudent,
    linkDialogSignal,
  } = useAimsData(classAssignmentId, selectedTerm);

  const handleToolsChanged = useCallback(async () => {
    await flushPendingScores();
    queryClient.invalidateQueries({ queryKey: ["class-record", classAssignmentId] });
    aimsQuery.refetch();
  }, [queryClient, classAssignmentId, aimsQuery.refetch, flushPendingScores]);

  const commitScoreInput = useCallback((inputEl: HTMLInputElement, studentId: string, category: "WW" | "PT" | "QA" | "EX", index: number): boolean => {
    const rawValue = inputEl.value.trim().toUpperCase();
    const isSpecial = rawValue === "A" || rawValue === "E";
    const key = getCellKey(studentId, category, index);
    const maxAllowed = getMaxForCell(category, index);

    if (isSpecial) {
      setInvalidCells((prev) => { if (!prev[key]) return prev; const next = { ...prev }; delete next[key]; return next; });
      inputEl.dataset.prev = rawValue;
      handleScoreUpdate(studentId, category, index, rawValue as any);
      return true;
    }
    const parsed = rawValue === "" ? 0 : Number(rawValue);
    if (Number.isNaN(parsed) || parsed < 0 || parsed > maxAllowed) {
      inputEl.value = inputEl.dataset.prev ?? "";
      setInvalidCells((prev) => ({ ...prev, [key]: `Score cannot exceed ${maxAllowed}.` }));
      const label = category === "QA" ? "QA" : category === "EX" ? (EXAM_SUB_TESTS[index]?.name ?? "EX") : `${category} ${index + 1}`;
      setError(`${label} score cannot exceed MAX (${maxAllowed}).`.trim());
      return false;
    }
    setInvalidCells((prev) => { if (!prev[key]) return prev; const next = { ...prev }; delete next[key]; return next; });
    inputEl.dataset.prev = String(parsed);
    handleScoreUpdate(studentId, category, index, parsed);
    return true;
  }, [getCellKey, getMaxForCell, handleScoreUpdate, setError]);

  const handleClearScores = useCallback(async () => {
    if (editAccess.isViewOnly || !classAssignmentId) return;
    await flushPendingScores();
    try { await gradesApi.clearScores(classAssignmentId, selectedTerm); setSuccess("Successfully cleared all scores for the current term."); await fetchClassRecord(); } catch (err: any) { setError(err?.response?.data?.message || "Failed to clear scores"); }
  }, [editAccess.isViewOnly, classAssignmentId, selectedTerm, fetchClassRecord, flushPendingScores]);

  const handleTermChange = useCallback(async (term: string) => {
    if (term === selectedTerm) return;
    await flushPendingScores();
    setSelectedTerm(term);
  }, [selectedTerm, flushPendingScores]);

  const handleCellFocus = useCallback((cat: "WW" | "PT" | "QA" | "EX", idx: number) => {
    if (cat === "EX") return;
    metaHook.openMetaEditor(cat, idx);
  }, [metaHook.openMetaEditor]);

  const saveAssessmentDetailsFlushed = useCallback(async () => {
    await flushPendingScores();
    await metaHook.saveAssessmentDetails();
  }, [flushPendingScores, metaHook.saveAssessmentDetails]);

  const saveColumnMetaFlushed = useCallback(async () => {
    await flushPendingScores();
    await metaHook.saveColumnMeta();
  }, [flushPendingScores, metaHook.saveColumnMeta]);

  const applyColumnMetaFromMobileFlushed = useCallback(async (category: "WW" | "PT" | "QA", index: number, description: string, date: string) => {
    await flushPendingScores();
    await metaHook.applyColumnMetaFromMobile(category, index, description, date);
  }, [flushPendingScores, metaHook.applyColumnMetaFromMobile]);

  if (loading) return <div className="flex min-h-[60vh] items-center justify-center"><div className="text-center"><div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/10"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Fetching class records…</p></div></div>;
  if (!classAssignment) return null;

  const classToolsSlot = classAssignmentId ? (
    <ClassRecordHeroTools
      classAssignmentId={classAssignmentId}
      selectedTerm={selectedTerm}
      aimsData={aimsData ?? null}
      isViewOnly={editAccess.isViewOnly}
      openLinkDialogSignal={linkDialogSignal}
      onChanged={handleToolsChanged}
      beforeImport={flushPendingScores}
      classContext={{
        subjectName: classAssignment.subject.name,
        sectionName: classAssignment.section.name,
        gradeLevel: classAssignment.section.gradeLevel,
        schoolYear: classAssignment.schoolYear,
      }}
    />
  ) : undefined;

  const rotationSlot =
    lockedTerm && classAssignment.subject.rotationTermRank ? (
      <RotationBanner
        subjectName={classAssignment.subject.name}
        rotationTermRank={classAssignment.subject.rotationTermRank}
        termLabel={termLabels[lockedTerm as keyof typeof termLabels] ?? lockedTerm}
        currentTermLabel={termLabels[currentTerm as keyof typeof termLabels] ?? currentTerm}
        siblings={rotationSiblings}
      />
    ) : undefined;

  return (
    <div className="space-y-0 animate-fade-in w-full pb-4 lg:px-6 lg:pb-12">
      {isArchivedAssignment && (
        <div className={`rounded-2xl border p-4 flex items-center gap-3 ${isTransferredAssignment ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-destructive/5 border-destructive/20 text-destructive'}`}>
          <AlertTriangle className="w-5 h-5 shrink-0" />
          <p className="text-sm font-semibold">
            {isTransferredAssignment
              ? `This class was transferred to ${successorTeacherName ?? 'another teacher'}. Viewing grade history — editing is disabled.`
              : `This class assignment is ${classAssignment?.archivedReason?.toLowerCase() ?? 'archived'}. Viewing grade history — editing is disabled.`}
          </p>
        </div>
      )}

      <div className="overflow-clip bg-transparent lg:rounded-2xl lg:border lg:border-border lg:bg-card lg:shadow-xs">
      {isDesktop ? (
        <ClassRecordHero
          classAssignment={classAssignment}
          effectiveWeightsSource={effectiveWeights?.source ?? null}
          activeWeights={activeWeights}
          stats={stats}
          onStartTour={() => { if (window.innerWidth < 1024) { setShowMobileWarning(true); } else { setIsTourOpen(true); window.dispatchEvent(new Event("tour:start")); } }}
          selectedTerm={selectedTerm}
          onTermChange={handleTermChange}
          lockedTerm={lockedTerm}
          termLabels={termLabels}
          isViewOnly={editAccess.isViewOnly}
          userName={userName}
          toolsSlot={classToolsSlot}
          rotationSlot={rotationSlot}
        />
      ) : (
        <MobileClassRecordHero
          classAssignment={classAssignment}
          activeWeights={activeWeights}
          stats={stats}
          selectedTerm={selectedTerm}
          onTermChange={handleTermChange}
          lockedTerm={lockedTerm}
          termLabels={termLabels}
          isViewOnly={editAccess.isViewOnly}
          toolsSlot={classToolsSlot}
          rotationSlot={rotationSlot}
        />
      )}

      <GradeStatusBanner currentTerm={currentTerm} selectedTerm={selectedTerm} termEndDate={currentTerm === "T1" ? termDates?.t1EndDate : currentTerm === "T2" ? termDates?.t2EndDate : termDates?.t3EndDate} effectiveNow={classRecordQuery.data?.effectiveNow ?? null} gradeLock={gradeLock} colors={colors} editRequestStatus={editAccess.editRequestStatus} editTimeRemaining={editAccess.editTimeRemaining} onRequestEdit={!isArchivedAssignment && editAccess.canRequestEdit ? editAccess.openEditRequestModal : undefined} onEndWindow={editAccess.windowRequestId ? () => setEndWindowOpen(true) : undefined} termLabels={termLabels} termDatesDerived={termDates?.derived} locks={classRecordQuery.data?.locks ?? null} termFinalized={isTermFinalized} editWindowOpen={editAccess.editRequestStatus === "window_open"} awaitingRefinalize={editAccess.editRequestStatus === "awaiting_refinalize"} variant="flush" />

      {/* Temporary cover banner - distinct from the inherited/reassignment notice */}
      {cover && <CoverStatusBanner cover={cover} />}
      {coveringFor && <CoveringBanner covering={coveringFor} />}
      {coverActivity.length > 0 && <CoverActivityNote entries={coverActivity} />}

      {/* Inherited Grades Notice */}
      {inheritedFromTeachers.length > 0 && (
        <InheritedGradesNotice
          inheritedFromTeachers={inheritedFromTeachers}
          inheritedGrades={inheritedGrades}
          mergedRecords={mergedRecords}
          selectedTerm={selectedTerm}
        />
      )}

      {mergedRecords.length === 0 ? (
        <div className="border-t border-dashed border-slate-300 p-12 text-center">
          <p className="text-muted-foreground font-medium">No learners enrolled in this class for this school year.</p>
        </div>
      ) : (
        <>
          {!isDesktop && (
            <ClassRecordMobileList records={sortedRecords} selectedTerm={selectedTerm} onOpenEditor={mobileEditor.openMobileEditor} getDisplayFinalGrade={getDisplayFinalGrade} getGradeColor={getGradeColor} isViewOnly={editAccess.isViewOnly} aimsByStudent={aimsByStudent} aimsAssessments={aimsAssessments} />
          )}

      <ClassRecordTable classAssignment={classAssignment} effectiveWeights={effectiveWeights} selectedTerm={selectedTerm} gradingMode={gradingMode} isViewOnly={editAccess.isViewOnly} separateByGender={separateByGender} onSeparateByGenderChange={setSeparateByGender} showAssessmentDetails={showAssessmentDetails} onToggleAssessmentDetails={() => setShowAssessmentDetails((p) => !p)} onClearScores={handleClearScores} ledgerHeaderRef={layout.ledgerHeaderRef} topNavHeight={layout.topNavHeight} ledgerHeaderHeight={Math.ceil(layout.ledgerHeaderHeight)} stickyOffset={layout.stickyOffset} wwCount={metaHook.wwCount} ptCount={metaHook.ptCount} hpsData={hpsData} sortedRecords={sortedRecords} maleRecords={maleRecords} femaleRecords={femaleRecords} onRemoveTask={removeTask} onAddTask={addTask} onHpsUpdate={handleHpsUpdate} onScoreCommit={commitScoreInput} onCellFocus={handleCellFocus} isCellInvalid={isCellInvalid} transmutationTable={transmutationTable} aimsAssessments={aimsAssessments} aimsByStudent={aimsByStudent} aimsAllAssessments={aimsAllAssessments} assessmentHeaderNode={<AssessmentHeader showAssessmentDetails={showAssessmentDetails} assessmentDetailsRef={layout.assessmentDetailsRef} metaEditorRef={layout.metaEditorRef} wwCount={metaHook.wwCount} ptCount={metaHook.ptCount} wwMeta={metaHook.wwMeta} ptMeta={metaHook.ptMeta} qaMeta={metaHook.qaMeta} setWwMeta={metaHook.setWwMeta} setPtMeta={metaHook.setPtMeta} setQaMeta={metaHook.setQaMeta} saveAssessmentDetails={saveAssessmentDetailsFlushed} savingMeta={metaHook.savingMeta} selectedColumn={metaHook.selectedColumn} setSelectedColumn={metaHook.setSelectedColumn} metaEditorDraft={metaHook.metaEditorDraft} setMetaEditorDraft={metaHook.setMetaEditorDraft} saveColumnMeta={saveColumnMetaFlushed} isViewOnly={editAccess.isViewOnly} />} />

      {isDesktop ? (
        <ClassDescriptorFooter average={stats?.avg ?? null} totalLearners={mergedRecords.length} />
      ) : (
        <MobileClassDescriptor average={stats?.avg ?? null} totalLearners={mergedRecords.length} />
      )}

      <GradeEditModal
        open={mobileEditor.mobileEditorOpen}
        onOpenChange={(open) => {
          mobileEditor.setMobileEditorOpen(open);
          if (!open) {
            mobileEditor.setMobileEditorStudentId(null);
            mobileEditor.setMobileScoreDraft({});
          }
        }}
        selectedRecord={mobileEditor.selectedMobileRecord}
        selectedTerm={selectedTerm}
        mobileEditorTab={mobileEditor.mobileEditorTab}
        onTabChange={mobileEditor.setMobileEditorTab}
        wwCount={metaHook.wwCount}
        ptCount={metaHook.ptCount}
        wwMeta={metaHook.wwMeta}
        ptMeta={metaHook.ptMeta}
        qaMeta={metaHook.qaMeta}
        mobileScoreDraft={mobileEditor.mobileScoreDraft}
        invalidCells={invalidCells}
        getCellKey={getCellKey}
        getMobileDraftKey={getMobileDraftKey}
        getScoreFromGrade={(record, category, index) => computeScoreFromGrade(record, selectedTerm, category, index)}
        getMaxForCell={getMaxForCell}
        onMobileScoreDraftChange={mobileEditor.handleMobileDraftChange}
        onMobileScoreCommit={mobileEditor.commitMobileScore}
        onApplyColumnMeta={applyColumnMetaFromMobileFlushed}
        isViewOnly={editAccess.isViewOnly}
        aimsScores={mobileEditor.selectedMobileRecord ? aimsByStudent[mobileEditor.selectedMobileRecord.student.id] : undefined}
        aimsAssessmentTitles={Object.fromEntries(aimsAssessments.map(a => [a.assessmentId, a.title]))}
        aimsAllAssessments={aimsAllAssessments}
        aimsByStudent={aimsByStudent}
        onNavigateStudent={navigateMobileStudent}
        canNavigatePrev={mobileEditorIndex > 0}
        canNavigateNext={mobileEditorIndex >= 0 && mobileEditorIndex < sortedRecords.length - 1}
      />

          <ClassRecordTour isOpen={isTourOpen} onClose={() => { setIsTourOpen(false); setShowAssessmentDetails(false); metaHook.setSelectedColumn(null); window.dispatchEvent(new Event("tour:end")); }} setShowAssessmentDetails={setShowAssessmentDetails} setSelectedColumn={metaHook.setSelectedColumn} hasAimsColumns={aimsAssessments.length > 0} />

      <MobileWarningDialog open={showMobileWarning} onOpenChange={setShowMobileWarning} />

      <EditRequestModal open={editAccess.editRequestModalOpen} onOpenChange={editAccess.setEditRequestModalOpen} onSuccess={editAccess.onEditRequestSuccess} selectedTerm={selectedTerm} classAssignment={classAssignment} userName={userName} isFinalized={isTermFinalized} />

      <ConfirmDialog
        open={endWindowOpen}
        onOpenChange={(open) => {
          if (!open && !endingWindow) setEndWindowOpen(false);
        }}
        title="End correction session?"
        description="Your changes are saved. Editing will stop immediately and the registrar will review and re-finalize the grades."
        confirmLabel="End editing"
        destructive
        loading={endingWindow}
        onConfirm={() => void handleEndCorrectionWindow()}
      />
        </>
      )}
      </div>
    </div>
  );
}
