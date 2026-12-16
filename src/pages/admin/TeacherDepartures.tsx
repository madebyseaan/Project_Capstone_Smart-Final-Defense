import { useEffect, useMemo, useState } from "react";
import api from "@/lib/api";
import { toast } from "@/lib/toast";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

interface TeacherRow {
  id: string;
  firstName: string | null;
  lastName: string | null;
  status: string;
  teacher: { id: string; employeeId: string } | null;
}

interface PreviewClass {
  classAssignmentId: string;
  subjectCode: string;
  subjectName: string;
  sectionName: string;
  gradeLevel: string;
  learners: number;
  grades: number;
}

interface Preview {
  teacher: { id: string; name: string; employeeId: string; status: string };
  schoolYear: string;
  effectiveDate: string;
  term: string;
  classes: PreviewClass[];
  advisorySections: Array<{ id: string; name: string }>;
  alreadyRecorded: string | null;
}

export default function TeacherDepartures() {
  const [teachers, setTeachers] = useState<TeacherRow[]>([]);
  const [teacherId, setTeacherId] = useState("");
  const [effectiveDate, setEffectiveDate] = useState(new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState("RESIGNED");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [successors, setSuccessors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get("/admin/users", { params: { role: "TEACHER" } })
      .then((response) => {
        const payload: any = response.data;
        const rows: TeacherRow[] = payload?.users ?? (Array.isArray(payload) ? payload : []);
        setTeachers(rows.filter((row) => row.teacher));
      })
      .catch(() => toast.error("Could not load teachers"));
  }, []);

  const selected = useMemo(
    () => teachers.find((row) => row.teacher?.id === teacherId) ?? null,
    [teachers, teacherId],
  );

  const runPreview = async () => {
    if (!teacherId) return;
    setBusy(true);
    try {
      const { data } = await api.get<Preview>(`/admin/teachers/${teacherId}/departure/preview`, {
        params: { effectiveDate },
      });
      setPreview(data);
      setSuccessors({});
    } catch (error: any) {
      toast.error(error?.response?.data?.message ?? "Preview failed");
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const { data } = await api.post(`/admin/teachers/${teacherId}/departure`, {
        effectiveDate,
        reason,
        successors: preview.classes.map((row) => ({
          classAssignmentId: row.classAssignmentId,
          successorTeacherId: successors[row.classAssignmentId] || null,
        })),
      });
      toast.success(
        `${data.mode === "applied" ? "Departure applied" : "Departure scheduled"} - ${data.archived} archived, ${data.assigned} successor(s), term ${data.term}`,
      );
      setPreview(null);
    } catch (error: any) {
      toast.error(error?.response?.data?.message ?? "Could not record departure");
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!teacherId) return;
    setBusy(true);
    try {
      await api.delete(`/admin/teachers/${teacherId}/departure`);
      toast.success("Departure cancelled");
      setPreview(null);
    } catch (error: any) {
      toast.error(error?.response?.data?.message ?? "Could not cancel");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">Teacher Departures</h1>
        <p className="text-sm text-muted-foreground">
          Record a resignation or other departure with an effective date. Grades are never changed.
        </p>
      </div>

      <Card className="p-4 lg:p-6">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Teacher</span>
            <select
              className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground"
              value={teacherId}
              onChange={(event) => {
                setTeacherId(event.target.value);
                setPreview(null);
              }}
            >
              <option value="">Select a teacher</option>
              {teachers.map((row) => (
                <option key={row.teacher!.id} value={row.teacher!.id}>
                  {row.lastName}, {row.firstName} - {row.teacher!.employeeId}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Effective date</span>
            <input
              type="date"
              className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground"
              value={effectiveDate}
              onChange={(event) => {
                setEffectiveDate(event.target.value);
                setPreview(null);
              }}
            />
          </label>

          <label className="space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Reason</span>
            <select
              className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            >
              <option value="RESIGNED">Resigned</option>
              <option value="RETIRED">Retired</option>
              <option value="RETIRED_OR_RESIGNED">Retired / Resigned</option>
              <option value="LEFT">Other departure</option>
              <option value="DECEASED">Deceased</option>
              <option value="OTHER">Other</option>
            </select>
          </label>

          <div className="flex items-end">
            <Button className="h-10 w-full" onClick={runPreview} disabled={!teacherId || busy}>
              Preview
            </Button>
          </div>
        </div>
      </Card>

      {preview && (
        <Card className="space-y-4 p-4 lg:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-base font-semibold text-foreground">
                {preview.teacher.name} - {preview.teacher.employeeId}
              </p>
              <p className="text-sm text-muted-foreground">
                Effective {preview.effectiveDate.slice(0, 10)} - Term {preview.term} - S.Y. {preview.schoolYear}
              </p>
            </div>
            <span className="text-xs font-medium text-muted-foreground">
              {preview.classes.length} class(es), {preview.advisorySections.length} advisory
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  <th className="px-2 py-2 text-left">Class</th>
                  <th className="px-2 py-2 text-left">Learners</th>
                  <th className="px-2 py-2 text-left">Grades</th>
                  <th className="px-2 py-2 text-left">Successor</th>
                </tr>
              </thead>
              <tbody>
                {preview.classes.map((row) => (
                  <tr key={row.classAssignmentId} className="border-t border-border">
                    <td className="px-2 py-2 text-foreground">
                      {row.subjectCode} - {row.sectionName} ({row.gradeLevel.replace("GRADE_", "")})
                    </td>
                    <td className="px-2 py-2 text-muted-foreground">{row.learners}</td>
                    <td className="px-2 py-2 text-muted-foreground">{row.grades}</td>
                    <td className="px-2 py-2">
                      <select
                        className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm text-foreground"
                        value={successors[row.classAssignmentId] ?? ""}
                        onChange={(event) =>
                          setSuccessors((prev) => ({ ...prev, [row.classAssignmentId]: event.target.value }))
                        }
                      >
                        <option value="">No successor (flag)</option>
                        {teachers
                          .filter((candidate) => candidate.teacher?.id !== teacherId)
                          .map((candidate) => (
                            <option key={candidate.teacher!.id} value={candidate.teacher!.id}>
                              {candidate.lastName}, {candidate.firstName}
                            </option>
                          ))}
                      </select>
                    </td>
                  </tr>
                ))}
                {preview.classes.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-2 py-6 text-center text-muted-foreground">
                      No active classes for this teacher.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            {preview.teacher.status === "SUSPENDED" ? (
              <p className="text-xs font-medium text-muted-foreground">
                Departure applied — the account is suspended. Nothing left to cancel.
              </p>
            ) : (
              <>
                {preview.alreadyRecorded && (
                  <Button variant="outline" onClick={cancel} disabled={busy}>
                    Cancel scheduled departure
                  </Button>
                )}
                <Button onClick={confirm} disabled={busy || Boolean(preview.alreadyRecorded)}>
                  Record departure
                </Button>
              </>
            )}
          </div>
        </Card>
      )}

      {selected && !preview && (
        <p className="text-xs text-muted-foreground">
          Selected: {selected.lastName}, {selected.firstName} - {selected.teacher!.employeeId}
        </p>
      )}
    </div>
  );
}

