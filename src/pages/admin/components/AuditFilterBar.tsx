import type { ReactNode } from "react";
import { RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SearchInput } from "@/components/layout/SearchInput";
import type { AuditActorSummary } from "@/lib/api";
import { auditCategories, formatRole } from "./auditHelpers";

export type AuditPeriod = "all" | "today" | "7d" | "30d" | "90d";

export interface AuditFilters {
  search: string;
  action: string;
  severity: string;
  network: string;
  deviceType: string;
  outcome: string;
  actorId: string;
  category: string;
  period: AuditPeriod;
}

export const defaultAuditFilters: AuditFilters = {
  search: "",
  action: "all",
  severity: "all",
  network: "all",
  deviceType: "all",
  outcome: "all",
  actorId: "all",
  category: "all",
  period: "all",
};

export function countActiveAuditFilters(filters: AuditFilters): number {
  return (
    (filters.search.trim() ? 1 : 0) +
    (filters.action !== "all" ? 1 : 0) +
    (filters.severity !== "all" ? 1 : 0) +
    (filters.network !== "all" ? 1 : 0) +
    (filters.deviceType !== "all" ? 1 : 0) +
    (filters.outcome !== "all" ? 1 : 0) +
    (filters.actorId !== "all" ? 1 : 0) +
    (filters.category !== "all" ? 1 : 0) +
    (filters.period !== "all" ? 1 : 0)
  );
}

/** ISO start date for the selected period; `undefined` means all time. */
export function periodStart(period: AuditPeriod): string | undefined {
  if (period === "all") return undefined;
  if (period === "today") {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return start.toISOString();
  }
  const days = period === "7d" ? 7 : period === "30d" ? 30 : 90;
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

function FilterLabel({ children }: { children: ReactNode }) {
  return (
    <span className="text-[11px] font-medium text-muted-foreground">{children}</span>
  );
}

const triggerClass = "h-9 w-full rounded-lg text-xs font-medium normal-case tracking-normal";
const selectItemClass = "normal-case tracking-normal";

const actionOptions = [
  { value: "all", label: "All actions" },
  { value: "create", label: "Created" },
  { value: "update", label: "Updated" },
  { value: "delete", label: "Deleted" },
  { value: "login", label: "Login" },
  { value: "logout", label: "Logout" },
  { value: "config", label: "Configured" },
  { value: "view", label: "Viewed" },
  { value: "export", label: "Exported" },
];

const categoryOptions = [
  { value: "all", label: "All activity areas" },
  ...auditCategories.map((category) => ({ value: category.value, label: category.label })),
];

const severityOptions = [
  { value: "all", label: "All risk levels" },
  { value: "info", label: "Info" },
  { value: "warning", label: "Warning" },
  { value: "critical", label: "Critical" },
];

const periodOptions = [
  { value: "all", label: "All time" },
  { value: "today", label: "Today" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
];

const outcomeOptions = [
  { value: "all", label: "Any result" },
  { value: "success", label: "Success" },
  { value: "failure", label: "Failure" },
];

const networkOptions = [
  { value: "all", label: "Any network" },
  { value: "Tailscale", label: "Tailscale" },
  { value: "School LAN", label: "School LAN" },
  { value: "Localhost", label: "Localhost" },
  { value: "Public Internet", label: "Public Internet" },
];

const deviceOptions = [
  { value: "all", label: "Any device" },
  { value: "Desktop", label: "Desktop" },
  { value: "Mobile", label: "Mobile" },
  { value: "Tablet", label: "Tablet" },
  { value: "Bot", label: "Bot" },
];

interface AuditFilterBarProps {
  filters: AuditFilters;
  onChange: (patch: Partial<AuditFilters>) => void;
  onReset: () => void;
  actors: AuditActorSummary[];
}

export function AuditFilterBar({ filters, onChange, onReset, actors }: AuditFilterBarProps) {
  const activeCount = countActiveAuditFilters(filters);
  const staffOptions = [
    { value: "all", label: "All staff" },
    ...actors.map((actor) => ({
      value: actor.userId,
      label: `${actor.name} · ${formatRole(actor.role)} (${actor.total})`,
    })),
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-foreground">Filter activity</h2>
          <p className="text-sm text-muted-foreground">
            Pick a staff member, activity area, or time period to narrow the log.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {activeCount > 0 && (
            <Badge variant="outline" className="bg-primary/10 text-primary border-primary/20 font-medium">
              {activeCount} active {activeCount === 1 ? "filter" : "filters"}
            </Badge>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onReset}
            disabled={activeCount === 0}
            className="h-9 text-xs"
          >
            <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
            Reset filters
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <div className="space-y-1.5 sm:col-span-2">
          <FilterLabel>Search logs</FilterLabel>
          <SearchInput
            value={filters.search}
            onChange={(value) => onChange({ search: value })}
            placeholder="Search names, targets, or details..."
            className="w-full"
            inputClassName="w-full"
          />
        </div>

        <div className="space-y-1.5">
          <FilterLabel>Staff member</FilterLabel>
          <Select
            value={filters.actorId}
            items={staffOptions}
            onValueChange={(value) => value && onChange({ actorId: value })}
          >
            <SelectTrigger className={triggerClass} aria-label="Staff member">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {staffOptions.map((option) => (
                <SelectItem key={option.value} value={option.value} className={selectItemClass}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <FilterLabel>Activity area</FilterLabel>
          <Select
            value={filters.category}
            items={categoryOptions}
            onValueChange={(value) => value && onChange({ category: value })}
          >
            <SelectTrigger className={triggerClass} aria-label="Activity area">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {categoryOptions.map((option) => (
                <SelectItem key={option.value} value={option.value} className={selectItemClass}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <FilterLabel>Action</FilterLabel>
          <Select
            value={filters.action}
            items={actionOptions}
            onValueChange={(value) => value && onChange({ action: value })}
          >
            <SelectTrigger className={triggerClass} aria-label="Action">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {actionOptions.map((option) => (
                <SelectItem key={option.value} value={option.value} className={selectItemClass}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <FilterLabel>Risk level</FilterLabel>
          <Select
            value={filters.severity}
            items={severityOptions}
            onValueChange={(value) => value && onChange({ severity: value })}
          >
            <SelectTrigger className={triggerClass} aria-label="Risk level">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {severityOptions.map((option) => (
                <SelectItem key={option.value} value={option.value} className={selectItemClass}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <FilterLabel>Time period</FilterLabel>
          <Select
            value={filters.period}
            items={periodOptions}
            onValueChange={(value) => value && onChange({ period: value as AuditPeriod })}
          >
            <SelectTrigger className={triggerClass} aria-label="Time period">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {periodOptions.map((option) => (
                <SelectItem key={option.value} value={option.value} className={selectItemClass}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <FilterLabel>Result</FilterLabel>
          <Select
            value={filters.outcome}
            items={outcomeOptions}
            onValueChange={(value) => value && onChange({ outcome: value })}
          >
            <SelectTrigger className={triggerClass} aria-label="Result">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {outcomeOptions.map((option) => (
                <SelectItem key={option.value} value={option.value} className={selectItemClass}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <FilterLabel>Network</FilterLabel>
          <Select
            value={filters.network}
            items={networkOptions}
            onValueChange={(value) => value && onChange({ network: value })}
          >
            <SelectTrigger className={triggerClass} aria-label="Network">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {networkOptions.map((option) => (
                <SelectItem key={option.value} value={option.value} className={selectItemClass}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <FilterLabel>Device</FilterLabel>
          <Select
            value={filters.deviceType}
            items={deviceOptions}
            onValueChange={(value) => value && onChange({ deviceType: value })}
          >
            <SelectTrigger className={triggerClass} aria-label="Device">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {deviceOptions.map((option) => (
                <SelectItem key={option.value} value={option.value} className={selectItemClass}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
    </div>
  );
}
