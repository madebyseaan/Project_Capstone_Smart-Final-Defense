import { useEffect, useState } from "react";
import { PageHeader } from "@/components/layout/PageHeader";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { adminApi, type TeachingLoadHistoryRow } from "@/lib/api";

interface SchoolYearOption {
  id: string;
  label: string;
  status: string;
}

interface SectionOption {
  id: string;
  name: string;
  gradeLevel?: string;
}

interface TeacherOption {
  id: string;
  firstName?: string;
  lastName?: string;
  employeeId?: string;
}

const REASON_OPTIONS = [
  "MANUAL_REASSIGNMENT",
  "CORRECTION",
  "NEW_ASSIGNMENT",
  "LEAVE",
  "DEPARTURE",
  "AUTO_FILL",
  "ROLLOVER",
  "RESEED",
  "REPAIR",
  "SYNC",
];

const PAGE_LIMIT = 50;

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function sectionLabel(row: TeachingLoadHistoryRow): string {
  if (row.sectionName) return row.sectionName;
  if (row.sectionExternalId != null) return `ATLAS section #${row.sectionExternalId}`;
  if (row.sectionId) return row.sectionId;
  return "Unresolved section";
}

function subjectLabel(row: TeachingLoadHistoryRow): string {
  if (row.subjectName) {
    return row.resolvedSubjectCode
      ? `${row.resolvedSubjectCode} · ${row.subjectName}`
      : row.subjectName;
  }
  if (row.subjectCode) return row.subjectCode;
  return "Unresolved subject";
}

function fromTeacherLabel(row: TeachingLoadHistoryRow): string {
  if (row.previousFacultyId) return row.previousTeacherName ?? row.previousFacultyId;
  if (row.previousAtlasId != null) return `ATLAS faculty #${row.previousAtlasId}`;
  return "—";
}

function toTeacherLabel(row: TeachingLoadHistoryRow): string {
  if (row.facultyId) return row.teacherName ?? row.facultyId;
  if (row.facultyAtlasId != null) return `ATLAS faculty #${row.facultyAtlasId}`;
  return "Removed";
}

export default function LoadHistory() {
  const [schoolYears, setSchoolYears] = useState<SchoolYearOption[]>([]);
  const [schoolYear, setSchoolYear] = useState("");
  const [sections, setSections] = useState<SectionOption[]>([]);
  const [teachers, setTeachers] = useState<TeacherOption[]>([]);
  const [sectionId, setSectionId] = useState("");
  const [teacherId, setTeacherId] = useState("");
  const [reason, setReason] = useState("");
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<TeachingLoadHistoryRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    adminApi
      .getSchoolYears()
      .then((res) => {
        const years = (res.data?.schoolYears ?? []) as SchoolYearOption[];
        setSchoolYears(Array.isArray(years) ? years : []);
        const active = years.find((year) => year.status === "ACTIVE");
        if (active?.label) setSchoolYear((prev) => prev || active.label);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!schoolYear) {
      setSections([]);
      setTeachers([]);
      return;
    }
    adminApi
      .getClassAssignmentOptions(schoolYear)
      .then((res) => {
        setSections(((res.data?.sections ?? []) as SectionOption[]) || []);
        setTeachers(((res.data?.teachers ?? []) as TeacherOption[]) || []);
      })
      .catch(() => {
        setSections([]);
        setTeachers([]);
      });
  }, [schoolYear]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    adminApi
      .getTeachingLoadHistory({
        schoolYear: schoolYear || undefined,
        sectionId: sectionId || undefined,
        teacherId: teacherId || undefined,
        reason: reason || undefined,
        page,
        limit: PAGE_LIMIT,
      })
      .then((res) => {
        if (cancelled) return;
        setRows(Array.isArray(res.data?.rows) ? res.data.rows : []);
        setTotal(typeof res.data?.total === "number" ? res.data.total : 0);
      })
      .catch((err: { message?: string }) => {
        if (cancelled) return;
        setRows([]);
        setTotal(0);
        setError(err?.message ?? "Failed to load teaching load history");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [schoolYear, sectionId, teacherId, reason, page]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));
  const startRow = total === 0 ? 0 : (page - 1) * PAGE_LIMIT + 1;
  const endRow = Math.min(total, page * PAGE_LIMIT);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Teaching Load History"
        description="Read-only record of ATLAS teaching-load ownership changes and discrepancies. This page never changes class assignments."
      />

      <Card className="p-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1">
            <span className="text-xs font-medium text-muted-foreground">School year</span>
            <select
              className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground"
              value={schoolYear}
              onChange={(event) => {
                setSchoolYear(event.target.value);
                setPage(1);
              }}
            >
              <option value="">Active school year</option>
              {schoolYears.map((year) => (
                <option key={year.id} value={year.label}>
                  {year.label}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Section</span>
            <select
              className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground"
              value={sectionId}
              onChange={(event) => {
                setSectionId(event.target.value);
                setPage(1);
              }}
            >
              <option value="">All sections</option>
              {sections.map((section) => (
                <option key={section.id} value={section.id}>
                  {section.name}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Teacher</span>
            <select
              className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground"
              value={teacherId}
              onChange={(event) => {
                setTeacherId(event.target.value);
                setPage(1);
              }}
            >
              <option value="">All teachers</option>
              {teachers.map((teacher) => {
                const name = `${teacher.lastName ?? ""}, ${teacher.firstName ?? ""}`.replace(/^, |, $/g, "").trim();
                return (
                  <option key={teacher.id} value={teacher.id}>
                    {name || teacher.employeeId || teacher.id}
                  </option>
                );
              })}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Reason</span>
            <select
              className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground"
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
                setPage(1);
              }}
            >
              <option value="">All reasons</option>
              {REASON_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
        </div>
      </Card>

      <Card className="p-0">
        {error ? (
          <div className="px-4 py-10 text-center text-sm text-destructive">{error}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-2">Changed at</th>
                  <th className="px-3 py-2">Section</th>
                  <th className="px-3 py-2">Subject</th>
                  <th className="px-3 py-2">From → To</th>
                  <th className="px-3 py-2">Reason</th>
                  <th className="px-3 py-2">Category</th>
                  <th className="px-3 py-2">Discrepancy</th>
                  <th className="px-3 py-2">Batch</th>
                </tr>
              </thead>
              <tbody>
                {loading && rows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">
                      Loading teaching load history...
                    </td>
                  </tr>
                ) : rows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">
                      No teaching load changes recorded.
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => (
                    <tr key={row.id} className="border-t border-border align-top">
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                        {formatDate(row.changedAt)}
                      </td>
                      <td className="px-3 py-2 text-foreground">{sectionLabel(row)}</td>
                      <td className="px-3 py-2 text-foreground">{subjectLabel(row)}</td>
                      <td className="px-3 py-2 text-foreground">
                        <span className="text-muted-foreground">{fromTeacherLabel(row)}</span>
                        <span className="mx-1 text-muted-foreground" aria-hidden="true">
                          →
                        </span>
                        <span>{toTeacherLabel(row)}</span>
                      </td>
                      <td className="px-3 py-2 text-foreground">{row.reason || "—"}</td>
                      <td className="px-3 py-2 text-foreground">{row.category || "—"}</td>
                      <td className="px-3 py-2">
                        {row.discrepancy ? (
                          <Badge variant="destructive">{row.discrepancy}</Badge>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {row.batchKey ?? "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3">
          <span className="text-xs text-muted-foreground">
            {total === 0 ? "No rows" : `Showing ${startRow}–${endRow} of ${total}`}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage((prev) => Math.max(1, prev - 1))}
              disabled={loading || page <= 1}
            >
              Previous
            </Button>
            <span className="text-xs text-muted-foreground">
              Page {page} of {totalPages}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage((prev) => Math.min(totalPages, prev + 1))}
              disabled={loading || page >= totalPages}
            >
              Next
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}
