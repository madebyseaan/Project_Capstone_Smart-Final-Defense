import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Calculator,
  CheckCircle2,
  Info,
  Layers,
  Loader2,
  Music,
  RotateCcw,
  Save,
  Wrench,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageHeader } from "@/components/layout/PageHeader";
import { PageError } from "@/components/layout/PageError";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { useTheme } from "@/contexts/ThemeContext";
import { cn } from "@/lib/utils";
import { adminApi } from "@/lib/api";
import type { GradingConfig as GradingConfigType } from "@/lib/api";
import { toast } from "@/lib/toast";
import { SubjectWeightsPanel } from "./components/SubjectWeightsPanel";

interface GroupMeta {
  label: string;
  description: string;
  icon: React.ElementType;
  legacy?: boolean;
  note?: string;
}

const GROUP_META: Record<string, GroupMeta> = {
  CORE: {
    label: "Core",
    description: "Core learning areas use 20% WW, 50% PT, and 30% TE.",
    icon: BookOpen,
  },
  MAPEH: {
    label: "MAPEH",
    description: "Music, Arts, Physical Education, and Health use 20/60/20.",
    icon: Music,
  },
  TLE: {
    label: "TLE",
    description: "EPP/TLE learning areas use 20% WW, 60% PT, and 20% TE.",
    icon: Wrench,
  },
  MATH_SCIENCE: {
    label: "Math & Science (legacy)",
    description: "From the old curriculum. Under DO 015, Math and Science use the same 20/50/30 as Core.",
    icon: Calculator,
    legacy: true,
    note: "Shown only because old subjects still use this group. New Math and Science subjects use Core.",
  },
};

const ACTIVE_ORDER = ["CORE", "MAPEH", "TLE"];

function WeightInput({
  id,
  value,
  onValueChange,
}: {
  id: string;
  value: number;
  onValueChange: (value: number) => void;
}) {
  const [text, setText] = useState(() => String(value));
  const [prevValue, setPrevValue] = useState(value);

  if (value !== prevValue) {
    setPrevValue(value);
    if ((parseInt(text, 10) || 0) !== value) {
      setText(String(value));
    }
  }

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const digits = event.target.value
      .replace(/\D/g, "")
      .replace(/^0+(?=\d)/, "")
      .slice(0, 3);
    setText(digits);
    onValueChange(Math.min(100, parseInt(digits, 10) || 0));
  };

  return (
    <div className="relative">
      <Input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={text}
        onChange={handleChange}
        onBlur={() => setText(String(parseInt(text, 10) || 0))}
        className="h-11 rounded-lg border-border pr-8 text-xl font-bold tabular-nums"
      />
      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-muted-foreground">
        %
      </span>
    </div>
  );
}

function validate(config: GradingConfigType): boolean {
  return (
    config.writtenWorkWeight +
      config.performanceTaskWeight +
      config.quarterlyAssessWeight ===
    100
  );
}

function GroupCard({
  config,
  meta,
  dirty,
  valid,
  saving,
  saved,
  onChange,
  onSave,
}: {
  config: GradingConfigType;
  meta: GroupMeta;
  dirty: boolean;
  valid: boolean;
  saving: boolean;
  saved: boolean;
  onChange: (
    field: "writtenWorkWeight" | "performanceTaskWeight" | "quarterlyAssessWeight",
    value: number,
  ) => void;
  onSave: () => void;
}) {
  const Icon = meta.icon;
  const { colors } = useTheme();
  const total =
    config.writtenWorkWeight +
    config.performanceTaskWeight +
    config.quarterlyAssessWeight;
  const usage = config.usageCount ?? config.subjects?.length ?? 0;
  const hasUsage = usage > 0;

  const subjectGroups = useMemo(() => {
    const groups = new Map<string, number>();
    for (const subject of config.subjects ?? []) {
      const baseName = subject.name.replace(/\s*\d+$/, "").trim() || subject.name;
      groups.set(baseName, (groups.get(baseName) ?? 0) + 1);
    }
    return Array.from(groups.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [config.subjects]);

  return (
    <Card
      className={cn(
        "gap-0 overflow-hidden rounded-xl border bg-card p-0 shadow-sm",
        dirty ? "border-primary/40" : "border-border",
      )}
    >
      <div className="flex items-start justify-between gap-4 px-5 pt-5">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Icon className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h3 className="!text-base font-semibold text-foreground">{meta.label}</h3>
              {saved ? (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-primary">
                  <CheckCircle2 className="h-3 w-3" />
                  Saved
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 text-sm text-muted-foreground">{meta.description}</p>
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1 text-right">
          {hasUsage ? (
            <p className="text-sm font-semibold text-foreground">
              {usage} {usage === 1 ? "subject" : "subjects"}
            </p>
          ) : (
            <Badge
              variant="outline"
              className="border-border bg-muted/40 text-xs font-medium text-muted-foreground"
            >
              No active classes
            </Badge>
          )}
          <p className="text-xs text-muted-foreground">
            {config.isDepEdDefault ? "DepEd default" : "Custom"}
          </p>
        </div>
      </div>

      <CardContent className="space-y-4 px-5 pb-5 pt-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor={`${config.id}-ww`} className="text-xs font-medium text-muted-foreground">
              Written Work
            </Label>
            <WeightInput
              id={`${config.id}-ww`}
              value={config.writtenWorkWeight}
              onValueChange={(value) => onChange("writtenWorkWeight", value)}
            />
            <p className="text-[11px] text-muted-foreground">Quizzes and written work</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${config.id}-pt`} className="text-xs font-medium text-muted-foreground">
              Performance Task
            </Label>
            <WeightInput
              id={`${config.id}-pt`}
              value={config.performanceTaskWeight}
              onValueChange={(value) => onChange("performanceTaskWeight", value)}
            />
            <p className="text-[11px] text-muted-foreground">Projects and performances</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${config.id}-te`} className="text-xs font-medium text-muted-foreground">
              Term Examination
            </Label>
            <WeightInput
              id={`${config.id}-te`}
              value={config.quarterlyAssessWeight}
              onValueChange={(value) => onChange("quarterlyAssessWeight", value)}
            />
            <p className="text-[11px] text-muted-foreground">Term exam</p>
          </div>
        </div>

        <div>
          <div className="flex h-2.5 overflow-hidden rounded-full bg-muted">
            <div
              className="border-r-2 border-card transition-all duration-300"
              style={{
                width: `${Math.max(0, config.writtenWorkWeight)}%`,
                backgroundColor: colors.primary,
              }}
            />
            <div
              className="border-r-2 border-card transition-all duration-300"
              style={{
                width: `${Math.max(0, config.performanceTaskWeight)}%`,
                backgroundColor: colors.secondary,
              }}
            />
            <div
              className="transition-all duration-300"
              style={{
                width: `${Math.max(0, config.quarterlyAssessWeight)}%`,
                backgroundColor: colors.accent,
              }}
            />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: colors.primary }}
              />
              WW {config.writtenWorkWeight}%
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: colors.secondary }}
              />
              PT {config.performanceTaskWeight}%
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: colors.accent }}
              />
              TE {config.quarterlyAssessWeight}%
            </span>
            <span
              className={cn(
                "ml-auto font-semibold",
                valid ? "text-foreground" : "text-destructive",
              )}
            >
              {total}% total
            </span>
          </div>
        </div>

        <div className="flex items-end justify-between gap-3 border-t border-border pt-3">
          {subjectGroups.length > 0 ? (
            <details className="min-w-0">
              <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
                Subjects ({usage})
              </summary>
              <div className="mt-2 max-h-32 overflow-y-auto pr-1">
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  {subjectGroups.map((group) => (
                    <span key={group.name}>
                      {group.name}
                      {group.count > 1 ? ` ×${group.count}` : ""}
                    </span>
                  ))}
                </div>
              </div>
            </details>
          ) : (
            <span className="text-xs text-muted-foreground">
              No subjects assigned in the active school year
            </span>
          )}

          <Button
            size="sm"
            variant={dirty ? "default" : "outline"}
            onClick={onSave}
            disabled={!dirty || !valid || saving}
            className="shrink-0 gap-1.5"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : dirty ? (
              <Save className="h-3.5 w-3.5" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5" />
            )}
            {saving ? "Saving…" : dirty ? "Save" : saved ? "Saved" : "No changes"}
          </Button>
        </div>

        {meta.note ? (
          <p className="text-xs text-muted-foreground">{meta.note}</p>
        ) : null}
      </CardContent>
    </Card>
  );
}

export default function GradingConfig() {
  const [configs, setConfigs] = useState<GradingConfigType[]>([]);
  const [originalConfigs, setOriginalConfigs] = useState<GradingConfigType[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingType, setSavingType] = useState<string | null>(null);
  const [savedTypes, setSavedTypes] = useState<Set<string>>(new Set());
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);

  const fetchConfigs = async () => {
    try {
      setLoading(true);
      const response = await adminApi.getGradingConfig();
      setConfigs(response.data.configs);
      setOriginalConfigs(response.data.configs);
      setSavedTypes(new Set());
      setError(null);
    } catch (err) {
      console.error("Failed to fetch grading config:", err);
      setError("Failed to load grading configuration");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchConfigs();
  }, []);

  const isDirty = (config: GradingConfigType): boolean => {
    const original = originalConfigs.find((row) => row.subjectType === config.subjectType);
    if (!original) return false;
    return (
      config.writtenWorkWeight !== original.writtenWorkWeight ||
      config.performanceTaskWeight !== original.performanceTaskWeight ||
      config.quarterlyAssessWeight !== original.quarterlyAssessWeight
    );
  };

  const changedTypes = configs.filter(isDirty).map((config) => config.subjectType);
  const visibleConfigs = configs.filter((config) => (config.usageCount ?? 0) > 0);
  const anyInvalid = visibleConfigs.some((config) => !validate(config));

  const handleWeightChange = (
    subjectType: string,
    field: "writtenWorkWeight" | "performanceTaskWeight" | "quarterlyAssessWeight",
    value: number,
  ) => {
    setConfigs((previous) =>
      previous.map((config) =>
        config.subjectType === subjectType
          ? { ...config, [field]: value, isDepEdDefault: false }
          : config,
      ),
    );
    setSavedTypes((previous) => {
      if (!previous.has(subjectType)) return previous;
      const next = new Set(previous);
      next.delete(subjectType);
      return next;
    });
  };

  const handleSaveGroup = async (config: GradingConfigType) => {
    if (!validate(config)) {
      toast.error("Weights must add up to exactly 100%.");
      return;
    }
    const meta = GROUP_META[config.subjectType];
    setSavingType(config.subjectType);
    try {
      const response = await adminApi.updateGradingConfig(config.subjectType, {
        writtenWorkWeight: config.writtenWorkWeight,
        performanceTaskWeight: config.performanceTaskWeight,
        quarterlyAssessWeight: config.quarterlyAssessWeight,
      });
      const updated: GradingConfigType = {
        ...response.data.config,
        usageCount: config.usageCount,
        subjects: config.subjects,
      };
      setConfigs((previous) =>
        previous.map((row) => (row.subjectType === config.subjectType ? updated : row)),
      );
      setOriginalConfigs((previous) =>
        previous.map((row) => (row.subjectType === config.subjectType ? updated : row)),
      );
      setSavedTypes((previous) => new Set(previous).add(config.subjectType));
      toast.success(`${meta?.label ?? config.subjectType} weights saved`);
    } catch (err) {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response?.data?.message ??
        "Failed to save grading weights";
      toast.error(message);
    } finally {
      setSavingType(null);
    }
  };

  const handleReset = async () => {
    setResetting(true);
    try {
      const response = await adminApi.resetGradingConfig();
      setConfigs(response.data.configs);
      setOriginalConfigs(response.data.configs);
      setSavedTypes(new Set());
      setConfirmReset(false);
      toast.success("Reset to DepEd defaults");
    } catch (err) {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response?.data?.message ??
        "Failed to reset to defaults";
      toast.error(message);
    } finally {
      setResetting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex h-[60vh] items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="text-muted-foreground">Loading grading weights…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="w-full min-w-0 space-y-6">
        <PageError
          title="Unable to Load Grading Weights"
          message={error}
          onRetry={fetchConfigs}
          retryLabel="Retry"
        />
      </div>
    );
  }

  const activeConfigs = ACTIVE_ORDER.map((type) =>
    configs.find((config) => config.subjectType === type),
  ).filter((config): config is GradingConfigType => Boolean(config));
  const legacyConfig = configs.find((config) => config.subjectType === "MATH_SCIENCE");
  const legacyUsage = legacyConfig?.usageCount ?? 0;

  return (
    <div className="w-full min-w-0 space-y-5">
      <PageHeader
        title="Grading Weights"
        description="Current fallback weights used when subject classification is LEGACY. For school-year rules, use Grading Profiles."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/admin/grading-profiles"
              className={buttonVariants({ variant: "default", size: "sm" })}
            >
              <Layers className="h-3.5 w-3.5" />
              Grading Profiles
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setConfirmReset(true)}
              disabled={resetting}
            >
              {resetting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" />
              )}
              Reset defaults
            </Button>
          </div>
        }
      />

      <div className="rounded-xl border border-border bg-card px-5 py-4">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Info className="h-4 w-4" />
          </div>
          <div className="space-y-2">
            <h2 className="!text-sm font-semibold text-foreground">
              Two DepEd groups, separate editable cards
            </h2>
            <div className="space-y-1.5 text-sm">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="font-medium text-foreground">Core</span>
                <span className="text-muted-foreground">
                  English, Filipino, Math, Science, AP, GMRC/Values
                </span>
                <span className="ml-auto font-mono text-xs font-semibold text-foreground">
                  20 / 50 / 30
                </span>
              </div>
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="font-medium text-foreground">Performance</span>
                <span className="text-muted-foreground">MAPEH and EPP/TLE</span>
                <span className="ml-auto font-mono text-xs font-semibold text-foreground">
                  20 / 60 / 20
                </span>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              SMART splits these into separate cards so each group can be edited independently.
              Changing a card affects only that group.
            </p>
          </div>
        </div>
      </div>

      {changedTypes.length > 0 ? (
        <div className="flex items-center gap-2 rounded-lg bg-primary/5 px-3 py-2 text-sm text-primary">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>
            Unsaved changes in {changedTypes.length} group
            {changedTypes.length === 1 ? "" : "s"}. Save each card individually.
          </span>
        </div>
      ) : null}

      {anyInvalid ? (
        <div className="flex items-center gap-2 rounded-lg bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>Each group must total exactly 100% before it can be saved.</span>
        </div>
      ) : null}

      <section className="space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="!text-sm font-semibold text-foreground">Active groups</h2>
          <span className="text-xs text-muted-foreground">
            {activeConfigs.length} group{activeConfigs.length === 1 ? "" : "s"}
          </span>
        </div>
        {activeConfigs.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Grading weight groups are not configured. Use Reset defaults to create them.
          </p>
        ) : (
          <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
            {activeConfigs.map((config) => (
              <GroupCard
                key={config.id}
                config={config}
                meta={
                  GROUP_META[config.subjectType] ?? {
                    label: config.subjectType,
                    description: "Grading weight group.",
                    icon: BookOpen,
                  }
                }
                dirty={isDirty(config)}
                valid={validate(config)}
                saving={savingType === config.subjectType}
                saved={savedTypes.has(config.subjectType)}
                onChange={(field, value) =>
                  handleWeightChange(config.subjectType, field, value)
                }
                onSave={() => void handleSaveGroup(config)}
              />
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="!text-sm font-semibold text-foreground">Legacy</h2>
          <span className="text-xs text-muted-foreground">Old curriculum only</span>
        </div>
        {legacyConfig && legacyUsage > 0 ? (
          <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
            <GroupCard
              config={legacyConfig}
              meta={GROUP_META.MATH_SCIENCE}
              dirty={isDirty(legacyConfig)}
              valid={validate(legacyConfig)}
              saving={savingType === legacyConfig.subjectType}
              saved={savedTypes.has(legacyConfig.subjectType)}
              onChange={(field, value) =>
                handleWeightChange(legacyConfig.subjectType, field, value)
              }
              onSave={() => void handleSaveGroup(legacyConfig)}
            />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Math &amp; Science legacy group is hidden because no subject uses it.
          </p>
        )}
      </section>

      <SubjectWeightsPanel configs={configs} />

      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title="Reset grading weights"
        description="Restore all four subject-type groups to their DepEd default weights? This resets Core, Math & Science, MAPEH, and TLE."
        confirmLabel="Reset to defaults"
        destructive
        loading={resetting}
        onConfirm={() => void handleReset()}
      >
        <p className="text-sm text-muted-foreground">
          This does not change Grading Profiles or per-subject overrides.
        </p>
      </ConfirmDialog>
    </div>
  );
}
