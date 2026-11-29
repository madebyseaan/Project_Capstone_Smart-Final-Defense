import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Layers, Plus, RefreshCw, RotateCcw } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { AppModal } from "@/components/app-modal";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { DataTable, usePagination, type TableColumn } from "@/components/data-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { adminApi, type GradingProfileAdminRow } from "@/lib/api";
import { toast } from "@/lib/toast";

const KEY_PATTERN = /^[A-Z][A-Z0-9_]{2,49}$/;

type WeightForm = {
  writtenWorkWeight: string;
  performanceTaskWeight: string;
  quarterlyAssessWeight: string;
  templateGroup: "CORE" | "PERFORMANCE";
};

const DEFAULT_FORM: WeightForm = {
  writtenWorkWeight: "20",
  performanceTaskWeight: "50",
  quarterlyAssessWeight: "30",
  templateGroup: "CORE",
};

function errorMessage(error: unknown): string {
  const value = error as {
    response?: { data?: { message?: string } };
    message?: string;
  };
  return value?.response?.data?.message ?? value?.message ?? "Something went wrong";
}

function parseWeights(form: WeightForm) {
  return {
    writtenWorkWeight: Number(form.writtenWorkWeight),
    performanceTaskWeight: Number(form.performanceTaskWeight),
    quarterlyAssessWeight: Number(form.quarterlyAssessWeight),
    templateGroup: form.templateGroup,
  };
}

function weightsValid(form: WeightForm): boolean {
  const weights = parseWeights(form);
  const values = [
    weights.writtenWorkWeight,
    weights.performanceTaskWeight,
    weights.quarterlyAssessWeight,
  ];
  return (
    values.every((value) => Number.isInteger(value) && value >= 0 && value <= 100) &&
    values.reduce((sum, value) => sum + value, 0) === 100
  );
}

function WeightFields({
  form,
  onChange,
  idPrefix,
}: {
  form: WeightForm;
  onChange: (next: WeightForm) => void;
  idPrefix: string;
}) {
  const total =
    (Number(form.writtenWorkWeight) || 0) +
    (Number(form.performanceTaskWeight) || 0) +
    (Number(form.quarterlyAssessWeight) || 0);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-ww`}>Written Work %</Label>
          <Input
            id={`${idPrefix}-ww`}
            type="number"
            min={0}
            max={100}
            value={form.writtenWorkWeight}
            onChange={(event) =>
              onChange({ ...form, writtenWorkWeight: event.target.value })
            }
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-pt`}>Performance Task %</Label>
          <Input
            id={`${idPrefix}-pt`}
            type="number"
            min={0}
            max={100}
            value={form.performanceTaskWeight}
            onChange={(event) =>
              onChange({ ...form, performanceTaskWeight: event.target.value })
            }
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-qa`}>Quarterly Assess %</Label>
          <Input
            id={`${idPrefix}-qa`}
            type="number"
            min={0}
            max={100}
            value={form.quarterlyAssessWeight}
            onChange={(event) =>
              onChange({ ...form, quarterlyAssessWeight: event.target.value })
            }
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-template`}>Template group</Label>
          <Select
            value={form.templateGroup}
            onValueChange={(value) =>
              onChange({
                ...form,
                templateGroup: (value ?? "CORE") as "CORE" | "PERFORMANCE",
              })
            }
          >
            <SelectTrigger id={`${idPrefix}-template`} className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="CORE">CORE</SelectItem>
              <SelectItem value="PERFORMANCE">PERFORMANCE</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Badge variant={total === 100 ? "secondary" : "outline"}>
          Sum: {total}% {total === 100 ? "✓" : "— must be 100"}
        </Badge>
      </div>
    </div>
  );
}

export default function GradingProfiles() {
  const queryClient = useQueryClient();
  const [schoolYear, setSchoolYear] = useState("");
  const [editProfile, setEditProfile] = useState<GradingProfileAdminRow | null>(null);
  const [editForm, setEditForm] = useState<WeightForm>(DEFAULT_FORM);
  const [addOpen, setAddOpen] = useState(false);
  const [newKey, setNewKey] = useState("");
  const [newForm, setNewForm] = useState<WeightForm>(DEFAULT_FORM);
  const [resetOpen, setResetOpen] = useState(false);

  const yearsQuery = useQuery({
    queryKey: ["admin", "school-years"],
    queryFn: () => adminApi.getSchoolYears().then((res) => res.data.schoolYears),
  });

  const years = yearsQuery.data ?? [];
  const defaultSchoolYear =
    years.find((year) => year.status === "ACTIVE")?.label ?? years[0]?.label ?? "";
  const activeYearLabel = years.find((year) => year.status === "ACTIVE")?.label ?? "";
  const activeSchoolYear = schoolYear || defaultSchoolYear;

  const profilesQuery = useQuery({
    queryKey: ["admin", "grading-profiles", activeSchoolYear],
    queryFn: () => adminApi.getGradingProfiles(activeSchoolYear).then((res) => res.data),
    enabled: activeSchoolYear.length > 0,
  });

  const profiles = useMemo(
    () => profilesQuery.data?.profiles ?? [],
    [profilesQuery.data],
  );
  const readOnly = profilesQuery.data?.schoolYear.archived ?? false;
  const selectedYearMeta = years.find((year) => year.label === activeSchoolYear);
  const yearArchived =
    selectedYearMeta?.status === "ARCHIVED" || Boolean(selectedYearMeta?.archivedAt);
  const isReadOnly = readOnly || yearArchived;
  const pagination = usePagination({ totalRows: profiles.length });

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["admin", "grading-profiles"] });

  const updateMutation = useMutation({
    mutationFn: async () => {
      if (!editProfile) return null;
      return (
        await adminApi.updateGradingProfile(editProfile.id, parseWeights(editForm))
      ).data;
    },
    onSuccess: () => {
      toast.success("Grading profile updated");
      setEditProfile(null);
      void invalidate();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const createMutation = useMutation({
    mutationFn: async () =>
      (
        await adminApi.createGradingProfile({
          key: newKey.trim(),
          schoolYear: activeSchoolYear,
          ...parseWeights(newForm),
        })
      ).data,
    onSuccess: () => {
      toast.success("Grading profile created");
      setAddOpen(false);
      setNewKey("");
      setNewForm(DEFAULT_FORM);
      void invalidate();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const resetMutation = useMutation({
    mutationFn: async () => (await adminApi.resetGradingProfiles()).data,
    onSuccess: (data) => {
      toast.success(
        data.recompute
          ? `Defaults restored; ${data.recompute.updated} grade(s) recomputed.`
          : "Defaults restored",
      );
      setResetOpen(false);
      void invalidate();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const openEdit = (profile: GradingProfileAdminRow) => {
    setEditProfile(profile);
    setEditForm({
      writtenWorkWeight: String(profile.writtenWorkWeight),
      performanceTaskWeight: String(profile.performanceTaskWeight),
      quarterlyAssessWeight: String(profile.quarterlyAssessWeight),
      templateGroup: profile.templateGroup === "PERFORMANCE" ? "PERFORMANCE" : "CORE",
    });
  };

  const columns: TableColumn<GradingProfileAdminRow>[] = [
    {
      key: "key",
      header: "Profile key",
      cell: (profile) => (
        <div className="min-w-0">
          <p className="font-medium text-foreground">{profile.key}</p>
          <p className="text-xs text-muted-foreground">{profile.schoolYear}</p>
        </div>
      ),
    },
    {
      key: "weights",
      header: "WW / PT / QA",
      cell: (profile) => (
        <span className="font-mono text-sm text-foreground">
          {profile.writtenWorkWeight} / {profile.performanceTaskWeight} /{" "}
          {profile.quarterlyAssessWeight}
        </span>
      ),
    },
    {
      key: "template",
      header: "Template",
      cell: (profile) => <Badge variant="outline">{profile.templateGroup}</Badge>,
    },
    {
      key: "source",
      header: "Source",
      cell: (profile) => (
        <Badge variant={profile.isDepEdDefault ? "secondary" : "outline"}>
          {profile.isDepEdDefault ? "DepEd default" : profile.source}
        </Badge>
      ),
    },
    {
      key: "usage",
      header: "Subjects using",
      align: "right",
      cell: (profile) => (
        <span className="text-sm text-foreground">{profile.usageCount}</span>
      ),
    },
    {
      key: "updated",
      header: "Last updated",
      cell: (profile) => (
        <span className="text-sm text-muted-foreground">
          {new Date(profile.updatedAt).toLocaleString()}
        </span>
      ),
    },
    {
      key: "actions",
      header: "",
      className: "w-24",
      cell: (profile) => (
        <div className="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            disabled={isReadOnly}
            onClick={() => openEdit(profile)}
          >
            Edit
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Grading Profiles"
        description="Versioned WW/PT/QA profiles by school year. Editing a profile affects every subject using its key and recomputes the active school year."
        badge={
          isReadOnly ? (
            <Badge variant="outline">Archived — read only</Badge>
          ) : (
            <Badge variant="secondary">Editable</Badge>
          )
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Select value={activeSchoolYear || null} onValueChange={(value) => setSchoolYear(value ?? "")}>
              <SelectTrigger className="w-44" aria-label="School year">
                <SelectValue placeholder="School year" />
              </SelectTrigger>
              <SelectContent>
                {(yearsQuery.data ?? []).map((year) => (
                  <SelectItem key={year.label} value={year.label}>
                    {year.label}
                    {year.status === "ARCHIVED" || year.archivedAt ? " (archived)" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              onClick={() => profilesQuery.refetch()}
              disabled={profilesQuery.isFetching}
            >
              <RefreshCw
                className={profilesQuery.isFetching ? "h-4 w-4 animate-spin" : "h-4 w-4"}
              />
              Refresh
            </Button>
            <Button
              variant="outline"
              onClick={() => setResetOpen(true)}
              disabled={
                isReadOnly ||
                !activeYearLabel ||
                activeSchoolYear !== activeYearLabel ||
                resetMutation.isPending
              }
            >
              <RotateCcw className="h-4 w-4" />
              Reset {activeYearLabel || "active year"} defaults
            </Button>
            <Button
              onClick={() => {
                setNewKey("");
                setNewForm(DEFAULT_FORM);
                setAddOpen(true);
              }}
              disabled={isReadOnly || !activeSchoolYear}
            >
              <Plus className="h-4 w-4" />
              Add profile
            </Button>
          </div>
        }
      />

      <DataTable
        columns={columns}
        rows={profiles}
        loading={profilesQuery.isLoading || yearsQuery.isLoading}
        error={
          profilesQuery.isError
            ? errorMessage(profilesQuery.error)
            : yearsQuery.isError
              ? errorMessage(yearsQuery.error)
              : null
        }
        rowKey={(profile) => profile.id}
        emptyTitle="No grading profiles for this school year"
        emptyHint="Seeded DepEd profiles appear here. Add a custom key if needed."
        onRetry={() => {
          void yearsQuery.refetch();
          void profilesQuery.refetch();
        }}
        pagination={pagination}
        title={activeSchoolYear ? `Profiles for ${activeSchoolYear}` : "Profiles"}
        description="Weights must be integers that sum to exactly 100."
      />

      <AppModal
        open={editProfile !== null}
        onOpenChange={(open) => {
          if (!open) setEditProfile(null);
        }}
        icon={<Layers className="h-6 w-6" />}
        title={editProfile ? `Edit ${editProfile.key}` : "Edit profile"}
        description={
          editProfile
            ? `${editProfile.schoolYear} - used by ${editProfile.usageCount} subject(s)`
            : undefined
        }
        size="lg"
        confirmLabel="Save profile"
        confirmDisabled={!weightsValid(editForm) || updateMutation.isPending}
        loading={updateMutation.isPending}
        onConfirm={() => updateMutation.mutate()}
      >
        <div className="space-y-4">
          {editProfile && editProfile.usageCount > 0 ? (
            <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/50 p-3 text-sm text-muted-foreground">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                This changes the weights for every subject using{" "}
                <span className="font-medium text-foreground">{editProfile.key}</span>.
                The active school year is recomputed once after saving.
              </span>
            </div>
          ) : null}
          <WeightFields form={editForm} onChange={setEditForm} idPrefix="edit-profile" />
        </div>
      </AppModal>

      <AppModal
        open={addOpen}
        onOpenChange={setAddOpen}
        icon={<Plus className="h-6 w-6" />}
        title="Add grading profile"
        description={`Create a custom profile for ${activeSchoolYear}.`}
        size="lg"
        confirmLabel="Create profile"
        confirmDisabled={
          !KEY_PATTERN.test(newKey.trim()) ||
          !weightsValid(newForm) ||
          createMutation.isPending
        }
        loading={createMutation.isPending}
        onConfirm={() => createMutation.mutate()}
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="new-profile-key">Profile key</Label>
            <Input
              id="new-profile-key"
              placeholder="CORE_2028"
              value={newKey}
              onChange={(event) => setNewKey(event.target.value.toUpperCase())}
            />
            <p className="text-xs text-muted-foreground">
              {"Pattern: ^[A-Z][A-Z0-9_]{2,49}$. Existing keys are never redefined."}
            </p>
          </div>
          <WeightFields form={newForm} onChange={setNewForm} idPrefix="new-profile" />
        </div>
      </AppModal>

      <ConfirmDialog
        open={resetOpen}
        onOpenChange={setResetOpen}
        title={`Reset ${activeYearLabel || "active year"} defaults`}
        description={`Restore the built-in DepEd default profiles for ${activeYearLabel || "the active school year"}. Custom keys and other school years are untouched.`}
        confirmLabel="Reset defaults"
        loading={resetMutation.isPending}
        onConfirm={() => resetMutation.mutate()}
      >
        <p className="text-sm text-muted-foreground">
          This is audited as a critical configuration change.
        </p>
      </ConfirmDialog>
    </div>
  );
}
