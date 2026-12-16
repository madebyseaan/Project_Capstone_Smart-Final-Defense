import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  Loader2,
  RefreshCw,
  Search,
  School,
  Unplug,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { gradesApi, type AimsCourseSummary } from "@/lib/api";

export interface AimsClassContext {
  subjectName: string;
  sectionName: string;
  gradeLevel: string;
  schoolYear: string;
}

interface AimsLinkFormProps {
  classAssignmentId: string;
  classContext?: AimsClassContext;
  onConnected: () => void;
  onCancel: () => void;
}

const gradeLevelLabels: Record<string, string> = {
  GRADE_7: "Grade 7",
  GRADE_8: "Grade 8",
  GRADE_9: "Grade 9",
  GRADE_10: "Grade 10",
};

/** AIMS course IDs are UUIDs. Accept a bare ID or an ID embedded in a pasted URL. */
const UUID_SHAPE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function normalizeCourseId(raw: string): string {
  const value = raw.trim();
  return value.match(UUID_SHAPE)?.[0] ?? value;
}

function mismatchChips(course: AimsCourseSummary): string[] {
  const match = course.match;
  if (!match) return [];
  const chips: string[] = [];
  if (!match.schoolYearMatched) chips.push("Different school year");
  if (!match.sectionMatched) chips.push("Different section");
  if (!match.subjectMatched) chips.push("Different subject");
  else if (course.gradeLevel && !match.gradeLevelMatched) chips.push("Different grade level");
  return chips;
}

function courseMeta(course: AimsCourseSummary): string {
  return [course.subject, course.sectionName, course.schoolYear, course.gradeLevel]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
}

/**
 * Pre-link warnings. Mirrors computeCourseWarnings() on the server so the
 * teacher sees the differences BEFORE anything is written — the old flow
 * linked first and unlinked on cancel.
 */
function buildReviewWarnings(course: AimsCourseSummary, context?: AimsClassContext): string[] {
  const match = course.match;
  if (!match || !context) return [];
  const warnings: string[] = [];
  if (course.schoolYear && context.schoolYear && !match.schoolYearMatched) {
    warnings.push(`School year mismatch: AIMS course is ${course.schoolYear}, class is ${context.schoolYear}`);
  }
  if (course.sectionName && context.sectionName && !match.sectionMatched) {
    warnings.push(`Section mismatch: AIMS course is "${course.sectionName}", class is "${context.sectionName}"`);
  }
  if (course.subject && context.subjectName && !match.subjectMatched) {
    warnings.push(`Subject mismatch: AIMS course is "${course.subject}", class is "${context.subjectName}"`);
  }
  return warnings;
}

export function AimsLinkForm({ classAssignmentId, classContext, onConnected, onCancel }: AimsLinkFormProps) {
  const [courses, setCourses] = useState<AimsCourseSummary[]>([]);
  const [scope, setScope] = useState<"teacher" | "school" | "none">("none");
  const [suggestedCourseId, setSuggestedCourseId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [showPicker, setShowPicker] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualId, setManualId] = useState("");
  const [search, setSearch] = useState("");
  const [linking, setLinking] = useState(false);
  const [review, setReview] = useState<{ course: AimsCourseSummary; warnings: string[] } | null>(null);

  const loadCourses = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const res = await gradesApi.getAimsCourses(classAssignmentId);
      const list = res.data.courses ?? [];
      setCourses(list);
      setScope(res.data.scope ?? "none");
      const suggested = res.data.suggestedCourseId;
      setSuggestedCourseId(suggested ?? null);
      setShowPicker(false);
      setSelectedId((prev) => {
        if (suggested && list.some((c) => c.id === suggested)) return suggested;
        if (prev && list.some((c) => c.id === prev)) return prev;
        return "";
      });
    } catch {
      setCourses([]);
      setScope("none");
      setSuggestedCourseId(null);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [classAssignmentId]);

  useEffect(() => {
    void loadCourses();
  }, [loadCourses]);

  useEffect(() => {
    if (!loading && courses.length === 0) setManualOpen(true);
  }, [loading, courses.length]);

  const suggestedCourse = useMemo(
    () => courses.find((c) => c.id === suggestedCourseId && !c.archived) ?? null,
    [courses, suggestedCourseId],
  );
  const pickedCourse = useMemo(() => courses.find((c) => c.id === selectedId) ?? null, [courses, selectedId]);

  /** Auto-confirm view: a confident match exists and the teacher hasn't asked to browse. */
  const autoMatch = !showPicker && !loading && !loadError ? suggestedCourse : null;
  const targetCourse = autoMatch ?? pickedCourse;

  const manualCourseId = normalizeCourseId(manualId);
  const manualInvalid = manualId.trim().length > 0 && !UUID_SHAPE.test(manualId);
  const effectiveCourseId = targetCourse?.id || manualCourseId;
  const canConnect = Boolean(effectiveCourseId) && !manualInvalid && !linking;

  const targetWarnings = targetCourse ? buildReviewWarnings(targetCourse, classContext) : [];

  const visibleCourses = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return courses;
    return courses.filter((c) =>
      [c.code, c.name, c.subject, c.sectionName, c.schoolYear, c.teacherName ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [courses, search]);

  const performLink = async (courseId: string) => {
    setLinking(true);
    try {
      const res = await gradesApi.linkAims(classAssignmentId, courseId);
      const serverWarnings = res.data.warnings ?? [];
      if (serverWarnings.length > 0) {
        toast.warning(serverWarnings[0]);
      } else {
        toast.success("AIMS course connected successfully");
      }
      onConnected();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to link AIMS course");
    } finally {
      setLinking(false);
    }
  };

  const startLink = () => {
    if (!effectiveCourseId || manualInvalid) return;

    if (targetCourse && targetWarnings.length > 0) {
      setReview({ course: targetCourse, warnings: targetWarnings });
      return;
    }

    void performLink(effectiveCourseId);
  };

  const confirmReview = () => {
    if (!review) return;
    const courseId = review.course.id;
    setReview(null);
    void performLink(courseId);
  };

  // ── Pre-link review view (nothing is written yet) ───────────────────
  if (review) {
    return (
      <>
        <DialogHeader className="pr-8">
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-500" aria-hidden="true" />
            Review before connecting
          </DialogTitle>
          <DialogDescription>
            This AIMS course doesn't fully match the class record. Nothing is linked until you confirm.
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-xl border border-border bg-muted/40 p-3">
          <p className="text-sm font-semibold text-foreground">{review.course.name}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{courseMeta(review.course)}</p>
        </div>

        <div className="space-y-2 rounded-xl border border-amber-300/50 bg-amber-50/60 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
          {review.warnings.map((w, i) => (
            <div key={i} className="flex items-start gap-2">
              <span aria-hidden="true" className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
              <p className="text-xs leading-relaxed text-foreground">{w}</p>
            </div>
          ))}
        </div>

        <p className="text-[11px] text-muted-foreground">
          Scores imported from this course land in the WW, PT, and TA columns of this class record. You can
          disconnect at any time.
        </p>

        <DialogFooter>
          <Button variant="outline" onClick={() => setReview(null)} disabled={linking}>
            Back
          </Button>
          <Button onClick={confirmReview} disabled={linking} className="gap-1.5">
            {linking && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {linking ? "Connecting…" : "Connect anyway"}
          </Button>
        </DialogFooter>
      </>
    );
  }

  // ── Link view ──────────────────────────────────────────────────────
  return (
    <>
      <DialogHeader className="pr-8">
        <DialogTitle>Connect to AIMS</DialogTitle>
        <DialogDescription>
          Link this class record to its AIMS LMS course. Imported scores arrive in the matching WW, PT, and TA
          columns.
        </DialogDescription>
      </DialogHeader>

      {classContext && (
        <div className="flex items-start gap-3 rounded-xl border border-border bg-muted/40 p-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background">
            <School className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-foreground">{classContext.subjectName}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {gradeLevelLabels[classContext.gradeLevel] ?? classContext.gradeLevel} · {classContext.sectionName}{" "}
              · {classContext.schoolYear}
            </p>
          </div>
        </div>
      )}

      {autoMatch && (
        <div className="space-y-2">
          <div className="rounded-xl border border-[var(--ledger-aims)] bg-[var(--ledger-aims-bg)] p-3">
            <div className="flex items-start gap-2.5">
              <span
                aria-hidden="true"
                className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--ledger-aims)]"
              >
                <Check className="h-3 w-3 text-white" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ledger-aims)]">
                  Matched to this class
                </p>
                <p className="mt-0.5 truncate text-sm font-semibold text-foreground">{autoMatch.name}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{courseMeta(autoMatch)}</p>

                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span className="rounded-md bg-background px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {autoMatch.code}
                  </span>
                  {mismatchChips(autoMatch).map((chip) => (
                    <span
                      key={chip}
                      className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
                    >
                      {chip}
                    </span>
                  ))}
                  {autoMatch.studentCount !== undefined && (
                    <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                      {autoMatch.studentCount} {autoMatch.studentCount === 1 ? "learner" : "learners"}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-muted-foreground">
              Found automatically from the subject and school year.
            </p>
            <button
              type="button"
              onClick={() => setShowPicker(true)}
              className="text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              Not this course? Choose another
            </button>
          </div>
        </div>
      )}

      {!autoMatch && loading && (
        <div className="space-y-2" aria-busy="true" aria-live="polite">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-16 animate-pulse rounded-xl border border-border bg-muted/40" />
          ))}
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> Loading courses from AIMS…
          </p>
        </div>
      )}

      {!autoMatch && !loading && loadError && (
        <div className="rounded-xl border border-border bg-muted/40 p-4">
          <p className="text-sm font-semibold text-foreground">Couldn't reach AIMS right now</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            The course list is unavailable. Retry, or paste a course ID below to connect manually.
          </p>
          <Button variant="outline" size="sm" onClick={loadCourses} className="mt-3 gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Try again
          </Button>
        </div>
      )}

      {!autoMatch && !loading && !loadError && courses.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <Label className="text-xs">Choose a course</Label>
            <div className="flex items-center gap-2">
              {suggestedCourse && (
                <button
                  type="button"
                  onClick={() => {
                    setShowPicker(false);
                    setSelectedId(suggestedCourse.id);
                  }}
                  className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                  <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                  Back to match
                </button>
              )}
              <span className="text-[11px] font-medium text-muted-foreground">
                {visibleCourses.length} of {courses.length}
              </span>
            </div>
          </div>

          {courses.length > 4 && (
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search code, subject, or section"
                aria-label="Search AIMS courses"
                className="h-9 pl-8"
              />
            </div>
          )}

          {scope === "school" && (
            <p className="rounded-lg bg-muted/50 px-2.5 py-1.5 text-[11px] text-muted-foreground">
              Couldn't match your courses by employee ID or email — showing every course for this school year.
            </p>
          )}

          <div className="max-h-64 space-y-2 overflow-y-auto pr-1" role="radiogroup" aria-label="AIMS courses">
            {visibleCourses.map((c) => {
              const selected = selectedId === c.id;
              const chips = mismatchChips(c);
              return (
                <button
                  key={c.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={c.archived}
                  onClick={() => {
                    setSelectedId(c.id);
                    setManualId("");
                  }}
                  className={cn(
                    "flex w-full items-start gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
                    selected
                      ? "border-[var(--ledger-aims)] bg-[var(--ledger-aims-bg)]"
                      : "border-border bg-card hover:bg-muted/50",
                    c.archived && "cursor-not-allowed opacity-50",
                  )}
                  title={c.archived ? "Archived in AIMS — not selectable" : undefined}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
                      selected
                        ? "border-[var(--ledger-aims)] bg-[var(--ledger-aims)]"
                        : "border-muted-foreground/40",
                    )}
                  >
                    {selected && <Check className="h-3 w-3 text-white" />}
                  </span>

                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                        {c.code}
                      </span>
                      <span className="min-w-0 truncate text-sm font-semibold text-foreground">{c.name}</span>
                    </span>

                    <span className="mt-1 block text-xs text-muted-foreground">{courseMeta(c)}</span>

                    {(c.id === suggestedCourseId || chips.length > 0 || c.archived || c.studentCount !== undefined) && (
                      <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {c.id === suggestedCourseId && !c.archived && (
                          <span className="rounded-full bg-[var(--ledger-aims)] px-2 py-0.5 text-[10px] font-semibold text-white">
                            Best match
                          </span>
                        )}
                        {chips.map((chip) => (
                          <span
                            key={chip}
                            className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
                          >
                            {chip}
                          </span>
                        ))}
                        {c.archived && (
                          <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                            Archived
                          </span>
                        )}
                        {c.studentCount !== undefined && (
                          <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                            {c.studentCount} {c.studentCount === 1 ? "learner" : "learners"}
                          </span>
                        )}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}

            {visibleCourses.length === 0 && (
              <p className="rounded-xl border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
                No course matches “{search.trim()}”.
              </p>
            )}
          </div>
        </div>
      )}

      {!autoMatch && !loading && !loadError && courses.length === 0 && (
        <div className="rounded-xl border border-dashed border-border bg-muted/30 px-4 py-6 text-center">
          <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-border bg-background">
            <Unplug className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          </span>
          <p className="mt-3 text-sm font-semibold text-foreground">No AIMS courses returned</p>
          <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
            AIMS didn't send any courses for this school year. Paste the course ID below to connect this class
            directly.
          </p>
        </div>
      )}

      {!autoMatch && (
        <div className="space-y-2">
          {!manualOpen ? (
            <button
              type="button"
              onClick={() => setManualOpen(true)}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-border px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
            >
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              Have a course ID? Enter it manually
            </button>
          ) : (
            <div className="space-y-2 rounded-xl border border-border bg-muted/30 p-3">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="aims-course-id" className="text-xs">
                  AIMS course ID
                </Label>
                {courses.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setManualOpen(false);
                      setManualId("");
                    }}
                    className="text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    Use the course list instead
                  </button>
                )}
              </div>

              <div className="relative">
                <Input
                  id="aims-course-id"
                  placeholder="550e8400-e29b-41d4-a716-446655440000"
                  value={manualId}
                  onChange={(e) => {
                    setManualId(e.target.value);
                    setSelectedId("");
                  }}
                  aria-invalid={manualInvalid || undefined}
                  aria-describedby="aims-course-id-help"
                  autoComplete="off"
                  spellCheck={false}
                  className="h-9 pr-8 font-mono text-xs"
                />
                {manualId.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setManualId("")}
                    aria-label="Clear course ID"
                    className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              {manualInvalid ? (
                <p role="alert" className="text-[11px] font-medium text-destructive">
                  That doesn't look like an AIMS course ID — it should look like 550e8400-e29b-41d4-a716-446655440000.
                </p>
              ) : (
                <p id="aims-course-id-help" className="text-[11px] text-muted-foreground">
                  Open the course in AIMS and copy the ID from the address bar — a full course URL is fine too.
                </p>
              )}
            </div>
          )}
        </div>
      )}

      <DialogFooter>
        <Button variant="outline" onClick={onCancel} disabled={linking}>
          Cancel
        </Button>
        <Button onClick={startLink} disabled={!canConnect} className="gap-1.5">
          {linking && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {linking ? "Connecting…" : targetWarnings.length > 0 ? "Review and connect" : "Connect"}
        </Button>
      </DialogFooter>
    </>
  );
}
