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
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageHeader } from "@/components/layout/PageHeader";
import { PageError } from "@/components/layout/PageError";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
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
        className="pr-7 text-lg font-bold border-border rounded-lg h-10"
      />
      <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground font-semibold text-xs">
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
  const total =
    config.writtenWorkWeight +
    config.performanceTaskWeight +
    config.quarterlyAssessWeight;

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
        "p-0 gap-0 border shadow-sm overflow-hidden rounded-xl bg-card",
        dirty ? "border-primary/40" : "border-border",
      )}
    >
      <div className="px-5 py-4 border-b border-border bg-muted/40">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="p-2 rounded-lg bg-primary/10 text-primary shrink-0">
              <Icon className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-semibold text-foreground">{meta.label}</h3>
                {config.isDepEdDefault ? (
                  <Badge variant="secondary">DepEd default</Badge>
                ) : (
                  <Badge variant="outline">Custom</Badge>
                )}
                {saved ? (
                  <Badge variant="secondary">
                    <CheckCircle2 className="w-3 h-3 mr-1" />
                    Saved
                  </Badge>
                ) : null}
              </div>
              <p className="mt-1 text-sm text-muted-foreground">{meta.description}</p>
            </div>
          </div>
          {config.usageCount !== undefined ? (
            <Badge variant="outline" className="shrink-0">
              {config.usageCount} subject{config.usageCount === 1 ? "" : "s"}
            </Badge>
          ) : null}
        </div>
        {meta.note ? (
          <p className="mt-2 text-xs text-muted-foreground">{meta.note}</p>
        ) : null}
      </div>

      <CardContent className="p-5 space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor={`${config.id}-ww`} className="text-sm font-medium text-foreground">
              Written Work
            </Label>
            <WeightInput
              id={`${config.id}-ww`}
              value={config.writtenWorkWeight}
              onValueChange={(value) => onChange("writtenWorkWeight", value)}
            />
            <p className="text-xs text-muted-foreground">Quizzes and written work</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${config.id}-pt`} className="text-sm font-medium text-foreground">
              Performance Task
            </Label>
            <WeightInput
              id={`${config.id}-pt`}
              value={config.performanceTaskWeight}
              onValueChange={(value) => onChange("performanceTaskWeight", value)}
            />
            <p className="text-xs text-muted-foreground">Projects and performances</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${config.id}-te`} className="text-sm font-medium text-foreground">
              Term Examination
            </Label>
            <WeightInput
              id={`${config.id}-te`}
              value={config.quarterlyAssessWeight}
              onValueChange={(value) => onChange("quarterlyAssessWeight", value)}
            />
            <p className="text-xs text-muted-foreground">Term exam</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <Badge variant={valid ? "secondary" : "destructive"}>
            Total {total}% {valid ? "" : "— must be 100%"}
          </Badge>
          <Button
            size="sm"
            variant={dirty ? "default" : "outline"}
            onClick={onSave}
            disabled={!dirty || !valid || saving}
            className="gap-1.5"
          >
            {saving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            {saving ? "Saving…" : dirty ? "Save this group" : saved ? "Saved" : "No changes"}
          </Button>
        </div>

        {subjectGroups.length > 0 ? (
          <details className="rounded-lg border border-border bg-muted/30 px-3 py-2">
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
              Show subject list ({config.usageCount ?? subjectGroups.length})
            </summary>
            <div className="mt-2 flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
              {subjectGroups.map((group) => (
                <Badge
                  key={group.name}
                  variant="outline"
                  className="text-xs font-normal"
                >
                  {group.name}
                  {group.count > 1 ? ` (${group.count})` : ""}
                </Badge>
              ))}
            </div>
          </details>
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
      <div className="flex items-center justify-center h-[60vh]">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
          <p className="text-muted-foreground">Loading grading weights…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-6">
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
  )
    .filter((config): config is GradingConfigType => Boolean(config))
    .filter((config) => (config.usageCount ?? 0) > 0);
  const legacyConfig = configs.find((config) => config.subjectType === "MATH_SCIENCE");
  const legacyUsage = legacyConfig?.usageCount ?? 0;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <PageHeader
        title="Grading Weights"
        description="Current fallback weights used when subject classification is LEGACY. For school-year rules, use Grading Profiles."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/admin/grading-profiles"
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <Layers className="w-3.5 h-3.5" />
              Grading Profiles
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setConfirmReset(true)}
              disabled={resetting}
            >
              {resetting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RotateCcw className="w-3.5 h-3.5" />
              )}
              Reset to DepEd defaults
            </Button>
          </div>
        }
      />

      <Card className="p-0 gap-0 border border-border shadow-sm bg-card rounded-xl">
        <CardContent className="p-5">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-lg bg-primary/10 text-primary shrink-0">
              <Info className="w-4 h-4" />
            </div>
            <div className="space-y-2 text-sm">
              <h2 className="font-semibold text-foreground">How these weights work</h2>
              <p className="text-muted-foreground">
                DepEd DO 015 defines two Junior High School weight groups:
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-border bg-muted/40 px-3 py-2">
                  <p className="font-medium text-foreground">Core</p>
                  <p className="text-muted-foreground">
                    English, Filipino, Math, Science, AP, GMRC/Values —{" "}
                    <span className="font-medium text-foreground">20 / 50 / 30</span>
                  </p>
                </div>
                <div className="rounded-lg border border-border bg-muted/40 px-3 py-2">
                  <p className="font-medium text-foreground">Performance</p>
                  <p className="text-muted-foreground">
                    MAPEH and EPP/TLE —{" "}
                    <span className="font-medium text-foreground">20 / 60 / 20</span>
                  </p>
                </div>
              </div>
              <p className="text-muted-foreground">
                SMART splits these into separate cards so each group can be edited independently.
                Changing a card affects only that group.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {changedTypes.length > 0 ? (
        <div className="flex items-start gap-2 rounded-xl border border-primary/20 bg-primary/5 px-4 py-3 text-primary">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <p className="text-sm">
            Unsaved changes in {changedTypes.length} group
            {changedTypes.length === 1 ? "" : "s"}. Use the Save button on each card.
          </p>
        </div>
      ) : null}

      {anyInvalid ? (
        <div className="flex items-start gap-2 rounded-xl border border-destructive/20 bg-destructive/5 px-4 py-3 text-destructive">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <p className="text-sm">Each group must total exactly 100% before it can be saved.</p>
        </div>
      ) : null}

      <section className="space-y-3">
        <div>
          <h2 className="text-base font-semibold text-foreground">Active groups</h2>
          <p className="text-sm text-muted-foreground">
            Each card saves independently. Saving Core never changes Math & Science or any other
            group.
          </p>
        </div>
        {activeConfigs.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No Core, MAPEH, or TLE subjects have assignments in the active school year.
          </p>
        ) : (
          <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
            {activeConfigs.map((config) => (
              <GroupCard
                key={config.id}
                config={config}
                meta={GROUP_META[config.subjectType] ?? {
                  label: config.subjectType,
                  description: "Grading weight group.",
                  icon: BookOpen,
                }}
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
        <div>
          <h2 className="text-base font-semibold text-foreground">Legacy</h2>
          <p className="text-sm text-muted-foreground">
            Retained for old subject rows. New Math and Science subjects use Core.
          </p>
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
