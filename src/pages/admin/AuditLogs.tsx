import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Calendar,
  Clock,
  Download,
  GraduationCap,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { adminApi, getPortalToken } from "@/lib/api";
import type { AdminAuditLog, AuditActorSummary, AuditLogFacets, AuditLogQuery } from "@/lib/api";
import { useTheme } from "@/contexts/ThemeContext";
import { PageHeader } from "@/components/layout/PageHeader";
import { StatCard } from "@/components/layout/StatCard";
import { DataTable, Dash, usePagination } from "@/components/data-table";
import type { TableColumn } from "@/components/data-table";
import { toast } from "@/lib/toast";
import { AuditLogDetailDialog } from "./components/AuditLogDetailDialog";
import {
  actionIcons,
  actionLabels,
  avatarInitials,
  CategoryBadge,
  defaultActionIcon,
  deviceTypeIcon,
  formatExactDate,
  formatRelative,
  formatRole,
  NetworkBadge,
  OutcomeBadge,
  resolveAuditCategory,
  SeverityBadge,
} from "./components/auditHelpers";
import {
  AuditFilterBar,
  countActiveAuditFilters,
  defaultAuditFilters,
  periodStart,
} from "./components/AuditFilterBar";
import type { AuditFilters } from "./components/AuditFilterBar";
import { AuditStaffActivity } from "./components/AuditStaffActivity";

// Only real grade-data writes use targetType "Grades". "Grade" is used by
// term finalization, EOSY and the daily Grade Completeness report, which must
// not inflate the live grade-change counter.
const GRADE_MUTATION_TARGET_TYPES = new Set(["Grades"]);
const NON_GRADE_MUTATION_PREFIXES = [
  "E-Class-Record Export",
  "AIMS Course Link",
  "AIMS Course Unlink",
];

function isGradeMutation(log: AdminAuditLog): boolean {
  if (!GRADE_MUTATION_TARGET_TYPES.has(log.targetType ?? "")) return false;
  return !NON_GRADE_MUTATION_PREFIXES.some((prefix) => (log.target ?? "").startsWith(prefix));
}

function buildFilterQuery(filters: AuditFilters): AuditLogQuery {
  return {
    action: filters.action !== "all" ? filters.action : undefined,
    severity: filters.severity !== "all" ? filters.severity : undefined,
    network: filters.network !== "all" ? filters.network : undefined,
    deviceType: filters.deviceType !== "all" ? filters.deviceType : undefined,
    outcome: filters.outcome !== "all" ? filters.outcome : undefined,
    userId: filters.actorId !== "all" ? filters.actorId : undefined,
    category: filters.category !== "all" ? filters.category : undefined,
    from: periodStart(filters.period),
    search: filters.search.trim() || undefined,
  };
}

function buildLogQuery(filters: AuditFilters, page: number, perPage: number): AuditLogQuery {
  return {
    ...buildFilterQuery(filters),
    limit: perPage,
    offset: (page - 1) * perPage,
  };
}

function logMatchesFilters(log: AdminAuditLog, filters: AuditFilters): boolean {
  if (filters.action !== "all" && log.action !== filters.action) return false;
  if (filters.severity !== "all" && log.severity !== filters.severity) return false;
  if (filters.network !== "all" && log.network !== filters.network) return false;
  if (filters.deviceType !== "all" && log.deviceType !== filters.deviceType) return false;
  if (filters.outcome !== "all" && log.outcome !== filters.outcome) return false;
  if (filters.actorId !== "all" && log.userId !== filters.actorId) return false;
  if (filters.category !== "all" && resolveAuditCategory(log.targetType) !== filters.category) return false;

  const from = periodStart(filters.period);
  if (from && log.createdAt) {
    if (new Date(log.createdAt).getTime() < new Date(from).getTime()) return false;
  }

  const term = filters.search.trim().toLowerCase();
  if (term) {
    const searchable = [
      log.user,
      log.username,
      log.target,
      log.targetType,
      log.details,
      log.ipAddress,
      log.browser,
      log.os,
      log.network,
    ];
    if (!searchable.some((value) => value?.toLowerCase().includes(term))) return false;
  }

  return true;
}

export default function AuditLogs() {
  const [logs, setLogs] = useState<AdminAuditLog[]>([]);
  const [facets, setFacets] = useState<AuditLogFacets>({ actors: [], targetTypes: [] });
  const [total, setTotal] = useState(0);
  const { colors } = useTheme();
  const [counts, setCounts] = useState({
    total: 0,
    today: 0,
    failed: 0,
    uniqueDevices: 0,
    logins: 0,
    critical: 0,
    gradeChanges: 0,
    activeStaff: 0,
  });
  const [loading, setLoading] = useState(true);
  const [facetsLoading, setFacetsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<AuditFilters>(defaultAuditFilters);
  const [view, setView] = useState<"feed" | "staff">("feed");
  const [exporting, setExporting] = useState(false);
  const [liveCount, setLiveCount] = useState(0);
  const [selectedLog, setSelectedLog] = useState<AdminAuditLog | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const eventSourceRef = useRef<EventSource | null>(null);
  const filtersRef = useRef(filters);

  const pagination = usePagination({ totalRows: total });
  const page = pagination.page;
  const perPage = pagination.rowsPerPage;
  const pageRef = useRef(page);
  const rowsPerPageRef = useRef(perPage);

  useEffect(() => {
    filtersRef.current = filters;
  }, [filters]);

  useEffect(() => {
    pageRef.current = page;
  }, [page]);

  useEffect(() => {
    rowsPerPageRef.current = perPage;
  }, [perPage]);

  const fetchLogs = useCallback(async () => {
    try {
      setLoading(true);
      const response = await adminApi.getLogs(buildLogQuery(filters, page, perPage));
      setLogs(response.data.logs);
      setTotal(response.data.total);
      setCounts({
        total: response.data.counts.total,
        today: response.data.counts.today ?? 0,
        failed: response.data.counts.failed ?? 0,
        uniqueDevices: response.data.counts.uniqueDevices ?? 0,
        logins: response.data.counts.logins,
        critical: response.data.counts.critical,
        gradeChanges: response.data.counts.gradeChanges ?? 0,
        activeStaff: response.data.counts.activeStaff ?? 0,
      });
      setLiveCount(0);
      setError(null);
    } catch (err) {
      console.error("Failed to fetch logs:", err);
      setError("Failed to load audit logs");
    } finally {
      setLoading(false);
    }
  }, [filters, page, perPage]);

  const fetchFacets = useCallback(async (showLoading = false) => {
    if (showLoading) setFacetsLoading(true);
    try {
      const response = await adminApi.getLogFacets();
      setFacets(response.data);
    } catch (err) {
      console.error("Failed to fetch audit facets:", err);
    } finally {
      setFacetsLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(fetchLogs, filters.search.trim() ? 300 : 0);
    return () => clearTimeout(timer);
  }, [fetchLogs, filters.search]);

  useEffect(() => {
    fetchFacets(true);
  }, [fetchFacets]);

  const refreshAll = () => {
    fetchLogs();
    fetchFacets();
  };

  // SSE real-time stream. Filters are read from a ref so typing in the search
  // box does not reconnect the stream.
  useEffect(() => {
    const token = getPortalToken();
    if (!token) return;

    let es: EventSource | null = null;
    let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
    let backoffMs = 2000;
    let cancelled = false;

    function connect() {
      if (cancelled) return;
      const url = '/api/admin/logs/stream';
      es = new EventSource(url);
      eventSourceRef.current = es;

      es.onmessage = (event) => {
        const newLog: AdminAuditLog = JSON.parse(event.data);
        if (logMatchesFilters(newLog, filtersRef.current)) {
          // Never insert a fresh row into a page other than the first: doing so
          // would shift the server-side offset window and duplicate/miss rows.
          if (pageRef.current === 1) {
            setLogs((prev) => [newLog, ...prev].slice(0, rowsPerPageRef.current));
          }
          setTotal((prev) => prev + 1);
        }
        setCounts((prev) => ({
          ...prev,
          total: prev.total + 1,
          today: prev.today + 1,
          failed: newLog.outcome === "failure" ? prev.failed + 1 : prev.failed,
          logins: newLog.action === "login" || newLog.action === "logout" ? prev.logins + 1 : prev.logins,
          critical: newLog.severity === "critical" ? prev.critical + 1 : prev.critical,
          gradeChanges: isGradeMutation(newLog) ? prev.gradeChanges + 1 : prev.gradeChanges,
        }));
        setLiveCount((n) => n + 1);
      };

      es.onopen = () => {
        backoffMs = 2000;
      };

      es.onerror = () => {
        es?.close();
        eventSourceRef.current = null;
        if (!cancelled) {
          reconnectTimeout = setTimeout(() => {
            backoffMs = Math.min(backoffMs * 2, 30000);
            connect();
          }, backoffMs);
        }
      };
    }

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      es?.close();
      eventSourceRef.current = null;
    };
  }, []);

  const handleFiltersChange = (patch: Partial<AuditFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
    pagination.setPage(1);
  };

  const handleResetFilters = () => {
    setFilters(defaultAuditFilters);
    pagination.setPage(1);
  };

  const handleSelectActor = (actor: AuditActorSummary) => {
    setFilters((prev) => ({ ...prev, actorId: actor.userId }));
    setView("feed");
    pagination.setPage(1);
  };

  const handleExport = async () => {
    try {
      setExporting(true);
      const response = await adminApi.exportLogs(buildFilterQuery(filters));
      if (response.headers["x-audit-export-truncated"] === "true") {
        const exported = response.headers["x-audit-export-count"] ?? "5,000";
        toast.warning(
          `Exported the most recent ${exported} events. Narrow the filters to export the rest.`,
        );
      }
      const blob = new Blob([response.data as BlobPart], { type: "text/csv" });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `audit-logs-${Date.now()}.csv`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err) {
      console.error("Failed to export logs:", err);
      toast.error("Failed to export logs");
    } finally {
      setExporting(false);
    }
  };

  const openDetail = (log: AdminAuditLog) => {
    setSelectedLog(log);
    setDetailOpen(true);
  };

  // The table is already server-paged: `logs` is the current page. Give the
  // DataTable an identity slice while keeping the hook's page/rows-per-page
  // state and the server's total for the footer.
  const serverPagination = {
    ...pagination,
    slice: <T,>(rows: T[]): T[] => rows,
  };
  const selectedActor = facets.actors.find((actor) => actor.userId === filters.actorId);
  const activeFilterCount = countActiveAuditFilters(filters);

  const actionBadge = (action: string) => {
    const icon = actionIcons[action] || defaultActionIcon;
    const label = actionLabels[action] || action;
    if (action === "delete") {
      return (
        <Badge variant="outline" className="bg-red-50 text-red-700 border-red-200 font-medium flex items-center gap-1 w-fit">
          {icon}{label}
        </Badge>
      );
    }
    if (action === "logout") {
      return (
        <Badge variant="outline" className="bg-muted text-muted-foreground border-border font-medium flex items-center gap-1 w-fit">
          {icon}{label}
        </Badge>
      );
    }
    return (
      <Badge
        variant="outline"
        className="font-medium flex items-center gap-1 w-fit"
        style={{ backgroundColor: `${colors.primary}12`, color: colors.primary, borderColor: `${colors.primary}30` }}
      >
        {icon}{label}
      </Badge>
    );
  };

  const columns: TableColumn<AdminAuditLog>[] = [
    {
      key: "action",
      header: "Action",
      skeleton: "badge",
      cell: (log) => actionBadge(log.action),
    },
    {
      key: "user",
      header: "Who",
      skeleton: "avatar",
      cell: (log) => (
        <div className="flex items-center gap-2.5">
          <div
            className="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0"
            style={{ backgroundColor: `${colors.primary}15`, color: colors.primary }}
          >
            {avatarInitials(log.user || "?")}
          </div>
          <div className="min-w-0">
            <p className="font-semibold text-sm text-foreground truncate max-w-[180px]">{log.user}</p>
            <p className="text-xs text-muted-foreground">{formatRole(log.userRole)}</p>
          </div>
        </div>
      ),
    },
    {
      key: "what",
      header: "What happened",
      skeleton: "name",
      className: "whitespace-normal min-w-[280px] max-w-[420px]",
      cell: (log) => (
        <div className="min-w-0 space-y-1.5">
          <CategoryBadge targetType={log.targetType} />
          <p className="text-sm font-medium text-foreground leading-snug line-clamp-2" title={log.details}>
            {log.details || log.target || "No description recorded"}
          </p>
          {log.target && log.details && log.target !== log.details ? (
            <p className="text-xs text-muted-foreground truncate max-w-[360px]" title={log.target}>
              {log.target}
            </p>
          ) : null}
        </div>
      ),
    },
    {
      key: "from",
      header: "Source",
      cell: (log) => {
        const hasNetwork = log.network && log.network !== "Unknown";
        if (!hasNetwork && !log.ipAddress) return <Dash />;
        return (
          <div className="space-y-1">
            {hasNetwork && <NetworkBadge network={log.network} />}
            {log.ipAddress ? (
              <p className="font-mono text-xs text-muted-foreground">{log.ipAddress}</p>
            ) : (
              <Dash />
            )}
          </div>
        );
      },
    },
    {
      key: "device",
      header: "Device",
      cell: (log) => {
        if (!log.browser && !log.os && !log.deviceType) return <Dash />;
        return (
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground shrink-0">{deviceTypeIcon(log.deviceType)}</span>
            <div className="min-w-0">
              <p className="text-sm text-foreground truncate max-w-[140px]">{log.browser || log.deviceType || "—"}</p>
              <p className="text-xs text-muted-foreground truncate max-w-[140px]">{log.os || "—"}</p>
            </div>
          </div>
        );
      },
    },
    {
      key: "severity",
      header: "Risk level",
      skeleton: "badge",
      cell: (log) => (
        <div className="flex items-center gap-1.5">
          <SeverityBadge severity={log.severity} />
          <OutcomeBadge outcome={log.outcome} />
        </div>
      ),
    },
    {
      key: "timestamp",
      header: "When",
      skeleton: "date",
      cell: (log) => (
        <div className="text-sm" title={formatExactDate(log.createdAt)}>
          <div className="flex items-center gap-1 font-medium text-foreground">
            <Clock className="w-3.5 h-3.5 text-muted-foreground" />
            {formatRelative(log.createdAt)}
          </div>
          <div className="flex items-center gap-1 text-xs text-muted-foreground">
            <Calendar className="w-3 h-3" />
            {log.timestamp}
          </div>
        </div>
      ),
    },
  ];

  const tableDescription = selectedActor
    ? `All recorded events for ${selectedActor.name}. Click a row for full details.`
    : `${total.toLocaleString()} matching ${total === 1 ? "event" : "events"}. Click a row for full details.`;

  return (
    <div className="space-y-6 animate-fade-in w-full">
      <PageHeader
        title="Audit Logs"
        description={`Plain-language record of who did what, from where, and on which device${liveCount > 0 ? ` — ${liveCount} new live` : ""}`}
        actions={
          <div className="flex items-center gap-3">
            <Button
              variant="outline"
              size="sm"
              className="border-border/70 bg-background hover:bg-muted/70 text-foreground font-medium text-xs"
              onClick={refreshAll}
              disabled={loading}
            >
              <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </Button>
            <Button
              onClick={handleExport}
              disabled={exporting}
              size="sm"
              className="font-semibold text-xs shadow-sm shadow-primary/20"
            >
              {exporting ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <Download className="w-4 h-4 mr-1.5" />}
              Export Logs
            </Button>
          </div>
        }
      />

      {/* Stats Row */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
        <StatCard label="Total Events" value={counts.total} numericValue={counts.total} icon={<Activity className="w-5 h-5" style={{ color: colors.primary }} />} iconClassName="bg-primary/10" />
        <StatCard label="Today" value={counts.today} numericValue={counts.today} icon={<Calendar className="w-5 h-5" style={{ color: colors.secondary }} />} iconClassName="bg-secondary/10" />
        <StatCard label="Grade Changes" value={counts.gradeChanges} numericValue={counts.gradeChanges} icon={<GraduationCap className="w-5 h-5" style={{ color: colors.primary }} />} iconClassName="bg-primary/10" />
        <StatCard label="Failed Attempts" value={counts.failed} numericValue={counts.failed} icon={<AlertTriangle className="w-5 h-5 text-destructive" />} iconClassName="bg-destructive/10" />
        <StatCard label="Critical" value={counts.critical} numericValue={counts.critical} icon={<ShieldAlert className="w-5 h-5 text-destructive" />} iconClassName="bg-destructive/10" />
        <StatCard label="Active Staff Today" value={counts.activeStaff} numericValue={counts.activeStaff} icon={<Users className="w-5 h-5" style={{ color: colors.primary }} />} iconClassName="bg-primary/10" />
      </div>

      <Tabs value={view} onValueChange={(value) => setView(value as "feed" | "staff")}>
        <TabsList className="h-9">
          <TabsTrigger value="feed" className="px-3 text-xs">
            Activity feed
          </TabsTrigger>
          <TabsTrigger value="staff" className="px-3 text-xs">
            Staff activity
          </TabsTrigger>
        </TabsList>

        <TabsContent value="feed" className="space-y-4">
          <Card className="p-4">
            <AuditFilterBar
              filters={filters}
              onChange={handleFiltersChange}
              onReset={handleResetFilters}
              actors={facets.actors}
            />
          </Card>

          <DataTable
            columns={columns}
            rows={logs}
            loading={loading}
            error={error}
            onRetry={fetchLogs}
            emptyTitle="No audit logs found"
            emptyHint={
              activeFilterCount > 0
                ? "Try adjusting or resetting your filters."
                : "No activity has been recorded yet."
            }
            emptySearchTerm={filters.search}
            title="Activity history"
            description={tableDescription}
            rowKey={(log) => log.id}
            onRowClick={openDetail}
            pagination={serverPagination}
          />
        </TabsContent>

        <TabsContent value="staff">
          <AuditStaffActivity
            actors={facets.actors}
            loading={facetsLoading}
            onViewActivity={handleSelectActor}
          />
        </TabsContent>
      </Tabs>

      <AuditLogDetailDialog log={selectedLog} open={detailOpen} onOpenChange={setDetailOpen} />
    </div>
  );
}
