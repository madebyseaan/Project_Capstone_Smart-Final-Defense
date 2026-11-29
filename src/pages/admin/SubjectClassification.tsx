import { useEffect, useMemo, useState } from "react";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Check,
  Eye,
  Info,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Tags,
  Undo2,
  X,
} from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { StatCard } from "@/components/layout/StatCard";
import { AppModal } from "@/components/app-modal";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import {
  DataTable,
  TableToolbar,
  usePagination,
  type TableColumn,
  type TableFilter,
} from "@/components/data-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { adminApi } from "@/lib/api";
import { REGULAR_PROGRAM, normalizeProgram } from "@/lib/programColor";
import type {
  SubjectClassificationBulkApproveResponse,
  SubjectClassificationItem,
  SubjectClassificationMutationResponse,
} from "@/lib/api";
import { toast } from "@/lib/toast";

const REVIEW_REASONS = [
  "UNKNOWN_PROFILE",
  "MISSING_CLASSIFICATION",
  "RECLASSIFICATION_PENDING",
  "ADMIN_OVERRIDE",
  "SPECIAL_PROGRAM_CONFIRMATION",
];

type ActionInput =
  | { kind: "approve"; id: string }
  | { kind: "reject"; id: string }
  | { kind: "release"; id: string }
  | { kind: "override"; id: string; gradingProfileKey: string }
  | { kind: "bulk"; ids: string[] };

type PendingDecision = {
  kind: "approve" | "reject";
  item: SubjectClassificationItem;
};

function errorMessage(error: unknown): string {
  const value = error as {
    response?: { data?: { message?: string } };
    message?: string;
  };
  return value?.response?.data?.message ?? value?.message ?? "Something went wrong";
}

function formatReason(reason: string | null): string {
  if (!reason) return "—";
  return reason
    .toLowerCase()
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function canApprove(item: SubjectClassificationItem): boolean {
  return Boolean(item.declaredGradingProfileKey) && item.classificationSource !== "ADMIN";
}

function DetailField({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <div className="mt-1 break-words text-sm text-foreground">{children}</div>
    </div>
  );
}

function DetailContent({ item }: { item: SubjectClassificationItem }) {
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <DetailField label="Code">{item.code}</DetailField>
        <DetailField label="Name">{item.name}</DetailField>
        <DetailField label="Type">{item.type}</DetailField>
        <DetailField label="Source">
          <Badge variant="outline">{item.classificationSource}</Badge>
        </DetailField>
        <DetailField label="Effective profile">
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
            {item.gradingProfileKey ?? "—"}
          </code>
        </DetailField>
        <DetailField label="Declared profile">
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
            {item.declaredGradingProfileKey ?? "—"}
          </code>
        </DetailField>
        <DetailField label="Programs">
          {item.programCodes.length > 0 ? item.programCodes.join(", ") : "All programs"}
        </DetailField>
        <DetailField label="Core curriculum">
          {item.isCoreCurriculum === null ? "Unknown" : item.isCoreCurriculum ? "Yes" : "No"}
        </DetailField>
        <DetailField label="Learning area">
          {item.learningArea.label
            ? `${item.learningArea.label}${item.learningArea.code ? ` (${item.learningArea.code})` : ""}`
            : item.learningArea.code ?? "—"}
        </DetailField>
        <DetailField label="Component of">{item.componentOf ?? "—"}</DetailField>
        <DetailField label="Effective from">{item.effectiveFrom ?? "—"}</DetailField>
        <DetailField label="Review reason">
          {item.needsReview ? formatReason(item.needsReviewReason) : "No review needed"}
        </DetailField>
        <DetailField label="Active school-year grades">
          {item.activeSchoolYearGradeCount}
        </DetailField>
        <DetailField label="Class assignments">{item.classAssignmentCount}</DetailField>
        <DetailField label="Classification updated">
          {formatDate(item.classificationUpdatedAt)}
        </DetailField>
        <DetailField label="Classification synced">
          {formatDate(item.classificationSyncedAt)}
        </DetailField>
        <DetailField label="Retired">
          {item.retiredAt ? `${formatDate(item.retiredAt)} (${item.retiredReason ?? "—"})` : "No"}
        </DetailField>
      </div>
    </div>
  );
}

export default function SubjectClassification() {
  const queryClient = useQueryClient();

  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [needsReview, setNeedsReview] = useState("all");
  const [reason, setReason] = useState("all");
  const [program, setProgram] = useState("all");
  const [profile, setProfile] = useState("all");
  const [retired, setRetired] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [detailId, setDetailId] = useState<string | null>(null);
  const [pendingDecision, setPendingDecision] = useState<PendingDecision | null>(null);
  const [overrideTarget, setOverrideTarget] = useState<SubjectClassificationItem | null>(null);
  const [overrideKey, setOverrideKey] = useState("");
  const [releaseTarget, setReleaseTarget] = useState<SubjectClassificationItem | null>(null);
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
      setSelectedIds(new Set());
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const filters = useMemo(
    () => ({
      search: debouncedSearch || undefined,
      program: program === "all" ? undefined : program,
      profile: profile === "all" ? undefined : profile,
      needsReview: needsReview === "all" ? undefined : needsReview === "true",
      reason: reason === "all" ? undefined : reason,
      retired: retired === "all" ? undefined : retired === "true",
      page,
      pageSize,
    }),
    [debouncedSearch, program, profile, needsReview, reason, retired, page, pageSize],
  );

  const listQuery = useQuery({
    queryKey: ["admin", "subject-classification", "list", filters],
    queryFn: () => adminApi.getSubjectClassifications(filters).then((res) => res.data),
    placeholderData: keepPreviousData,
  });

  const profilesQuery = useQuery({
    queryKey: ["admin", "subject-classification", "profiles"],
    queryFn: () => adminApi.getSubjectClassificationProfiles().then((res) => res.data.profiles),
  });

  const programsQuery = useQuery({
    queryKey: ["admin", "subject-classification", "programs"],
    queryFn: () => adminApi.getSubjectClassificationPrograms().then((res) => res.data.programs),
  });

  // Program options come from the database (subject programCodes + section
  // programs). REGULAR is the only code we force; everything else is data.
  const programOptions = useMemo(() => {
    const codes = new Set<string>([REGULAR_PROGRAM]);
    for (const raw of programsQuery.data ?? []) {
      const code = normalizeProgram(raw);
      if (code) codes.add(code);
    }
    return Array.from(codes).sort((a, b) =>
      a === REGULAR_PROGRAM ? -1 : b === REGULAR_PROGRAM ? 1 : a.localeCompare(b),
    );
  }, [programsQuery.data]);

  const healthQuery = useQuery({
    queryKey: ["admin", "subject-classification", "health"],
    queryFn: () => adminApi.getSubjectClassificationHealth().then((res) => res.data),
  });

  const detailQuery = useQuery({
    queryKey: ["admin", "subject-classification", "detail", detailId],
    queryFn: () =>
      adminApi.getSubjectClassification(detailId as string).then((res) => res.data.subject),
    enabled: detailId !== null,
  });

  const items = listQuery.data?.subjects ?? [];
  const total = listQuery.data?.total ?? 0;
  const totalPages = Math.max(1, listQuery.data?.totalPages ?? Math.ceil(total / pageSize));

  const detailItem =
    (detailId ? detailQuery.data : null) ??
    items.find((item) => item.id === detailId) ??
    null;

  const profiles = profilesQuery.data ?? [];

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["admin", "subject-classification"] });

  const actionMutation = useMutation<
    SubjectClassificationMutationResponse | SubjectClassificationBulkApproveResponse,
    unknown,
    ActionInput
  >({
    mutationFn: async (input) => {
      if (input.kind === "approve") {
        return (await adminApi.approveSubjectClassification(input.id)).data;
      }
      if (input.kind === "reject") {
        return (await adminApi.rejectSubjectClassification(input.id)).data;
      }
      if (input.kind === "release") {
        return (await adminApi.clearSubjectClassificationOverride(input.id)).data;
      }
      if (input.kind === "override") {
        return (
          await adminApi.overrideSubjectClassification(input.id, input.gradingProfileKey)
        ).data;
      }
      return (await adminApi.bulkApproveSubjectClassifications(input.ids)).data;
    },
    onSuccess: (data, input) => {
      if (input.kind === "bulk") {
        const bulk = data as SubjectClassificationBulkApproveResponse;
        toast.success(
          `Bulk approve: ${bulk.counts.approved} approved, ${bulk.counts.skipped} skipped, ${bulk.counts.failed} failed`,
        );
        setSelectedIds(new Set());
        setBulkConfirmOpen(false);
      } else {
        const message =
          input.kind === "approve"
            ? "Classification approved"
            : input.kind === "reject"
              ? "Declaration rejected"
              : input.kind === "release"
                ? "Admin override released to ATLAS"
                : "Classification overridden";
        toast.success(message);
        setPendingDecision(null);
        setOverrideTarget(null);
        setReleaseTarget(null);
      }
      void invalidate();
    },
    onError: (error) => {
      toast.error(errorMessage(error));
    },
  });

  const toggleSelected = (id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const togglePageSelection = () => {
    const allSelected = items.length > 0 && items.every((item) => selectedIds.has(item.id));
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const item of items) {
        if (allSelected) next.delete(item.id);
        else next.add(item.id);
      }
      return next;
    });
  };

  const resetPageAndSelection = () => {
    setPage(1);
    setSelectedIds(new Set());
  };

  const pagination: ReturnType<typeof usePagination> = useMemo(
    () => ({
      page,
      totalPages,
      rowsPerPage: pageSize,
      totalRows: total,
      setPage: (nextPage: number) => {
        setPage(nextPage);
        setSelectedIds(new Set());
      },
      setRowsPerPage: (rows: number) => {
        setPageSize(rows);
        setPage(1);
        setSelectedIds(new Set());
      },
      slice: <T,>(rows: T[]) => rows,
    }),
    [page, totalPages, pageSize, total],
  );

  const filterDefs: TableFilter[] = [
    {
      label: "Review",
      value: needsReview,
      onChange: (value) => {
        setNeedsReview(value);
        resetPageAndSelection();
      },
      options: [
        { label: "All reviews", value: "all" },
        { label: "Needs review", value: "true" },
        { label: "Clear", value: "false" },
      ],
    },
    {
      label: "Reason",
      value: reason,
      onChange: (value) => {
        setReason(value);
        resetPageAndSelection();
      },
      options: [
        { label: "All reasons", value: "all" },
        ...REVIEW_REASONS.map((item) => ({
          label: formatReason(item),
          value: item,
        })),
      ],
    },
    {
      label: "Program",
      value: program,
      onChange: (value) => {
        setProgram(value);
        resetPageAndSelection();
      },
      options: [
        { label: "All programs", value: "all" },
        ...programOptions.map((item) => ({ label: item, value: item })),
      ],
    },
    {
      label: "Profile",
      value: profile,
      onChange: (value) => {
        setProfile(value);
        resetPageAndSelection();
      },
      options: [
        { label: "All profiles", value: "all" },
        ...profiles.map((item) => ({ label: item.key, value: item.key })),
      ],
    },
    {
      label: "Status",
      value: retired,
      onChange: (value) => {
        setRetired(value);
        resetPageAndSelection();
      },
      options: [
        { label: "Active only", value: "false" },
        { label: "Retired only", value: "true" },
        { label: "All statuses", value: "all" },
      ],
    },
  ];

  const columns: TableColumn<SubjectClassificationItem>[] = [
    {
      key: "select",
      header: "",
      className: "w-10",
      cell: (item) => (
        <div onClick={(event) => event.stopPropagation()}>
          <Checkbox
            checked={selectedIds.has(item.id)}
            onChange={() => toggleSelected(item.id)}
            aria-label={`Select ${item.code}`}
          />
        </div>
      ),
    },
    {
      key: "subject",
      header: "Subject",
      cell: (item) => (
        <div className="min-w-0">
          <p className="font-medium text-foreground">{item.code}</p>
          <p className="text-xs text-muted-foreground">{item.name}</p>
        </div>
      ),
    },
    {
      key: "programs",
      header: "Program",
      cell: (item) =>
        item.programCodes.length > 0 ? (
          <span className="text-sm text-foreground">{item.programCodes.join(", ")}</span>
        ) : (
          <span className="text-sm text-muted-foreground">All programs</span>
        ),
    },
    {
      key: "effective",
      header: "Effective profile",
      cell: (item) =>
        item.gradingProfileKey ? (
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
            {item.gradingProfileKey}
          </code>
        ) : (
          <span className="text-sm text-muted-foreground">—</span>
        ),
    },
    {
      key: "declared",
      header: "Declared",
      cell: (item) =>
        item.declaredGradingProfileKey ? (
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
            {item.declaredGradingProfileKey}
          </code>
        ) : (
          <span className="text-sm text-muted-foreground">—</span>
        ),
    },
    {
      key: "source",
      header: "Source",
      cell: (item) => <Badge variant="outline">{item.classificationSource}</Badge>,
    },
    {
      key: "review",
      header: "Review reason",
      cell: (item) =>
        item.needsReview ? (
          <Badge variant="secondary">{formatReason(item.needsReviewReason)}</Badge>
        ) : (
          <span className="text-sm text-muted-foreground">—</span>
        ),
    },
    {
      key: "grades",
      header: "Active SY grades",
      align: "right",
      cell: (item) => <span className="text-sm text-foreground">{item.activeSchoolYearGradeCount}</span>,
    },
    {
      key: "retired",
      header: "Retired",
      cell: (item) =>
        item.retiredAt ? (
          <Badge variant="outline">Retired</Badge>
        ) : (
          <span className="text-sm text-muted-foreground">—</span>
        ),
    },
    {
      key: "actions",
      header: "",
      className: "w-36",
      cell: (item) => (
        <div
          className="flex items-center justify-end gap-1"
          onClick={(event) => event.stopPropagation()}
        >
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label={`View ${item.code}`}
            title="View details"
            onClick={() => setDetailId(item.id)}
          >
            <Eye className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label={`Approve ${item.code}`}
            title={canApprove(item) ? "Approve declared profile" : "No approvable declaration"}
            disabled={!canApprove(item) || actionMutation.isPending}
            onClick={() => setPendingDecision({ kind: "approve", item })}
          >
            <Check className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label={`Reject ${item.code}`}
            title="Reject declared profile"
            disabled={!item.declaredGradingProfileKey || actionMutation.isPending}
            onClick={() => setPendingDecision({ kind: "reject", item })}
          >
            <X className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label={`Override ${item.code}`}
            title="Override classification"
            disabled={actionMutation.isPending}
            onClick={() => {
              setOverrideTarget(item);
              setOverrideKey(item.gradingProfileKey ?? "");
            }}
          >
            <SlidersHorizontal className="h-4 w-4" />
          </Button>
          {item.classificationSource === "ADMIN" ? (
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              aria-label={`Release ${item.code} to ATLAS`}
              title="Release admin override to ATLAS"
              disabled={actionMutation.isPending}
              onClick={() => setReleaseTarget(item)}
            >
              <Undo2 className="h-4 w-4" />
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  const needsReviewTotal = healthQuery.data
    ? Object.values(healthQuery.data.byReason).reduce((sum, count) => sum + count, 0)
    : 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Subject Classification"
        description="Review ATLAS-declared profiles, approve or override the effective classification, and keep the active school year aligned."
        badge={<Badge variant="outline">Admin</Badge>}
        actions={
          <Button
            variant="outline"
            onClick={() => listQuery.refetch()}
            disabled={listQuery.isFetching}
          >
            <RefreshCw className={listQuery.isFetching ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
            Refresh
          </Button>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard compact label="Needs review" value={needsReviewTotal} numericValue={needsReviewTotal} icon={<ShieldAlert className="h-4 w-4" />} />
        <StatCard compact label="Retired" value={healthQuery.data?.retired ?? 0} numericValue={healthQuery.data?.retired ?? 0} icon={<Tags className="h-4 w-4" />} />
        <StatCard compact label="Missing profile" value={healthQuery.data?.missingProfile ?? 0} numericValue={healthQuery.data?.missingProfile ?? 0} icon={<Info className="h-4 w-4" />} />
        <StatCard
          compact
          label="ATLAS catalog"
          value={
            healthQuery.data?.lastSubjectCatalogVersion ?? (
              <span className="text-sm text-muted-foreground">Unknown</span>
            )
          }
        />
      </div>

      <DataTable
        columns={columns}
        rows={items}
        loading={listQuery.isLoading}
        error={listQuery.isError ? errorMessage(listQuery.error) : null}
        rowKey={(item) => item.id}
        onRowClick={(item) => setDetailId(item.id)}
        emptyTitle="No subjects match the filters"
        emptyHint="Adjust the filters or run an ATLAS classification sync."
        emptySearchTerm={debouncedSearch}
        onRetry={() => listQuery.refetch()}
        pagination={pagination}
        toolbar={
          <TableToolbar
            searchPlaceholder="Search subject code or name..."
            searchValue={search}
            onSearchChange={setSearch}
            filters={filterDefs}
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="ghost" size="sm" onClick={togglePageSelection} disabled={items.length === 0}>
                  {items.length > 0 && items.every((item) => selectedIds.has(item.id))
                    ? "Clear page"
                    : "Select page"}
                </Button>
                <Button
                  size="sm"
                  onClick={() => setBulkConfirmOpen(true)}
                  disabled={selectedIds.size === 0 || actionMutation.isPending}
                >
                  <Check className="h-4 w-4" />
                  Bulk approve ({selectedIds.size})
                </Button>
              </div>
            }
          />
        }
      />

      <AppModal
        open={detailId !== null}
        onOpenChange={(open) => {
          if (!open) setDetailId(null);
        }}
        icon={<Info className="h-6 w-6" />}
        title={detailItem ? `${detailItem.code} — ${detailItem.name}` : "Subject classification"}
        description="Declared vs effective profile, classification metadata, and current-year counts."
        size="lg"
        footer={
          detailItem ? (
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={() => setDetailId(null)}>
                Close
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setOverrideTarget(detailItem);
                  setOverrideKey(detailItem.gradingProfileKey ?? "");
                  setDetailId(null);
                }}
              >
                <SlidersHorizontal className="h-4 w-4" />
                Override
              </Button>
              {detailItem.classificationSource === "ADMIN" ? (
                <Button
                  variant="outline"
                  disabled={actionMutation.isPending}
                  onClick={() => {
                    setReleaseTarget(detailItem);
                    setDetailId(null);
                  }}
                >
                  <Undo2 className="h-4 w-4" />
                  Release to ATLAS
                </Button>
              ) : null}
              <Button
                variant="outline"
                disabled={!detailItem.declaredGradingProfileKey || actionMutation.isPending}
                onClick={() => {
                  setPendingDecision({ kind: "reject", item: detailItem });
                  setDetailId(null);
                }}
              >
                <X className="h-4 w-4" />
                Reject
              </Button>
              <Button
                disabled={!canApprove(detailItem) || actionMutation.isPending}
                onClick={() => {
                  setPendingDecision({ kind: "approve", item: detailItem });
                  setDetailId(null);
                }}
              >
                <Check className="h-4 w-4" />
                Approve
              </Button>
            </div>
          ) : (
            <div className="flex justify-end">
              <Button variant="outline" onClick={() => setDetailId(null)}>
                Close
              </Button>
            </div>
          )
        }
      >
        {detailQuery.isLoading && !detailItem ? (
          <p className="text-sm text-muted-foreground">Loading subject…</p>
        ) : detailItem ? (
          <DetailContent item={detailItem} />
        ) : (
          <p className="text-sm text-muted-foreground">Subject not found.</p>
        )}
      </AppModal>

      <ConfirmDialog
        open={pendingDecision !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDecision(null);
        }}
        title={pendingDecision?.kind === "approve" ? "Approve classification" : "Reject declaration"}
        description={
          pendingDecision
            ? `${pendingDecision.item.code}: ${
                pendingDecision.kind === "approve"
                  ? `apply ${pendingDecision.item.declaredGradingProfileKey ?? "the declared profile"} as the effective profile.`
                  : `clear the declared ${pendingDecision.item.declaredGradingProfileKey ?? "profile"} and keep the effective profile.`
              }`
            : undefined
        }
        confirmLabel={pendingDecision?.kind === "approve" ? "Approve" : "Reject"}
        destructive={pendingDecision?.kind === "reject"}
        loading={actionMutation.isPending}
        onConfirm={() => {
          if (!pendingDecision) return;
          if (pendingDecision.kind === "approve") {
            actionMutation.mutate({ kind: "approve", id: pendingDecision.item.id });
          } else {
            actionMutation.mutate({ kind: "reject", id: pendingDecision.item.id });
          }
        }}
      >
        {pendingDecision?.kind === "approve" && pendingDecision.item.activeSchoolYearGradeCount > 0 ? (
          <p className="text-sm text-muted-foreground">
            {pendingDecision.item.activeSchoolYearGradeCount} grade(s) in the active school year will be
            re-derived. Historical years are not touched.
          </p>
        ) : null}
      </ConfirmDialog>

      <AppModal
        open={overrideTarget !== null}
        onOpenChange={(open) => {
          if (!open) setOverrideTarget(null);
        }}
        icon={<SlidersHorizontal className="h-6 w-6" />}
        title="Override classification"
        description={
          overrideTarget
            ? `Set the effective grading profile for ${overrideTarget.code}. This is audited as an admin override.`
            : undefined
        }
        size="sm"
        confirmLabel="Apply override"
        confirmDisabled={!overrideKey}
        loading={actionMutation.isPending}
        onConfirm={() => {
          if (!overrideTarget || !overrideKey) return;
          actionMutation.mutate({
            kind: "override",
            id: overrideTarget.id,
            gradingProfileKey: overrideKey,
          });
        }}
      >
        <div className="space-y-2">
          <label className="text-sm font-medium text-foreground" htmlFor="override-profile">
            Grading profile
          </label>
          <Select
            value={overrideKey || null}
            onValueChange={(value) => setOverrideKey(value ?? "")}
          >
            <SelectTrigger id="override-profile" aria-label="Grading profile">
              <SelectValue placeholder="Select a profile" />
            </SelectTrigger>
            <SelectContent>
              {profiles.map((option) => (
                <SelectItem key={option.key} value={option.key}>
                  {option.key} · {option.writtenWorkWeight}/{option.performanceTaskWeight}/
                  {option.quarterlyAssessWeight}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {profiles.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No grading profiles are configured for the active school year.
            </p>
          ) : null}
        </div>
      </AppModal>

      <ConfirmDialog
        open={releaseTarget !== null}
        onOpenChange={(open) => {
          if (!open) setReleaseTarget(null);
        }}
        title="Release admin override"
        description={
          releaseTarget
            ? `${releaseTarget.code}: return control to ATLAS, clear the declaration, and mark the subject for review. The effective profile ${releaseTarget.gradingProfileKey ?? ""} stays until ATLAS re-declares.`
            : undefined
        }
        confirmLabel="Release to ATLAS"
        destructive
        loading={actionMutation.isPending}
        onConfirm={() => {
          if (!releaseTarget) return;
          actionMutation.mutate({ kind: "release", id: releaseTarget.id });
        }}
      >
        <p className="text-sm text-muted-foreground">
          This is audited as a critical configuration change.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={bulkConfirmOpen}
        onOpenChange={setBulkConfirmOpen}
        title="Bulk approve classifications"
        description={`Approve ${selectedIds.size} selected subject(s)? Invalid declarations and admin overrides are skipped.`}
        confirmLabel="Approve selected"
        loading={actionMutation.isPending}
        onConfirm={() => {
          if (selectedIds.size === 0) return;
          actionMutation.mutate({ kind: "bulk", ids: Array.from(selectedIds) });
        }}
      >        <p className="text-sm text-muted-foreground">
          Grade re-derivation runs once for the active school year after all valid approvals.
        </p>
      </ConfirmDialog>
    </div>
  );
}
