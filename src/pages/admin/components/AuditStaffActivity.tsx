import { useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SearchInput } from "@/components/layout/SearchInput";
import { DataTable, Dash, usePagination } from "@/components/data-table";
import type { TableColumn } from "@/components/data-table";
import type { AuditActorSummary } from "@/lib/api";
import { avatarInitials, formatRelative, formatRole } from "./auditHelpers";

interface AuditStaffActivityProps {
  actors: AuditActorSummary[];
  loading?: boolean;
  onViewActivity: (actor: AuditActorSummary) => void;
}

const roleFilterOptions = [
  { value: "all", label: "All roles" },
  { value: "TEACHER", label: "Teachers" },
  { value: "ADMIN", label: "Administrators" },
  { value: "REGISTRAR", label: "Registrars" },
];

const triggerClass = "h-9 w-40 rounded-lg text-xs font-medium normal-case tracking-normal";
const selectItemClass = "normal-case tracking-normal";

export function AuditStaffActivity({ actors, loading, onViewActivity }: AuditStaffActivityProps) {
  const [search, setSearch] = useState("");
  const [role, setRole] = useState("all");

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return actors.filter((actor) => {
      const roleMatch = role === "all" || actor.role.toUpperCase() === role;
      if (!roleMatch) return false;
      if (!term) return true;
      return (
        actor.name.toLowerCase().includes(term) ||
        (actor.employeeId ?? "").toLowerCase().includes(term) ||
        formatRole(actor.role).toLowerCase().includes(term)
      );
    });
  }, [actors, search, role]);

  const pagination = usePagination({ totalRows: filtered.length });

  const columns: TableColumn<AuditActorSummary>[] = [
    {
      key: "staff",
      header: "Staff member",
      skeleton: "avatar",
      cell: (actor) => (
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 bg-muted text-foreground">
            {avatarInitials(actor.name)}
          </div>
          <div className="min-w-0">
            <p className="font-semibold text-sm text-foreground truncate max-w-[220px]">{actor.name}</p>
            <p className="text-xs text-muted-foreground truncate max-w-[220px]">
              {actor.employeeId ? `Employee ID ${actor.employeeId}` : "No employee ID"}
            </p>
          </div>
        </div>
      ),
    },
    {
      key: "role",
      header: "Role",
      skeleton: "badge",
      cell: (actor) => (
        <Badge variant="outline" className="bg-muted/60 text-muted-foreground border-border font-medium w-fit">
          {formatRole(actor.role)}
        </Badge>
      ),
    },
    {
      key: "total",
      header: "Actions",
      skeleton: "number",
      align: "right",
      cell: (actor) => (
        <span className="text-sm font-semibold text-foreground tabular-nums">
          {actor.total.toLocaleString()}
        </span>
      ),
    },
    {
      key: "grades",
      header: "Grade changes",
      skeleton: "number",
      align: "right",
      cell: (actor) =>
        actor.gradeChanges > 0 ? (
          <span className="text-sm font-semibold text-foreground tabular-nums">
            {actor.gradeChanges.toLocaleString()}
          </span>
        ) : (
          <Dash />
        ),
    },
    {
      key: "critical",
      header: "Critical",
      skeleton: "badge",
      align: "right",
      cell: (actor) =>
        actor.critical > 0 ? (
          <Badge variant="outline" className="bg-red-50 text-red-700 border-red-200 font-medium">
            {actor.critical.toLocaleString()}
          </Badge>
        ) : (
          <Dash />
        ),
    },
    {
      key: "lastActive",
      header: "Last active",
      skeleton: "date",
      cell: (actor) => (
        <div className="text-sm">
          <p className="font-medium text-foreground">{formatRelative(actor.lastActiveAt)}</p>
          <p className="text-xs text-muted-foreground">
            {actor.lastActiveAt ? new Date(actor.lastActiveAt).toLocaleDateString() : "—"}
          </p>
        </div>
      ),
    },
    {
      key: "view",
      header: "",
      cell: () => (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-primary whitespace-nowrap">
          View logs
          <ChevronRight className="w-3.5 h-3.5" />
        </span>
      ),
    },
  ];

  return (
    <DataTable
      columns={columns}
      rows={filtered}
      loading={loading}
      emptyTitle="No staff activity found"
      emptyHint="Activity will appear here once staff members start using the system."
      emptySearchTerm={search}
      title="Staff activity"
      description="Per-person totals so grade changes and other actions can be traced to a staff member."
      rowKey={(actor) => actor.userId}
      onRowClick={onViewActivity}
      pagination={pagination}
      toolbar={
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">Search staff</span>
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder="Name or employee ID..."
              className="w-full sm:w-64"
              inputClassName="w-full"
            />
          </div>
          <div className="space-y-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">Role</span>
            <Select value={role} items={roleFilterOptions} onValueChange={(value) => value && setRole(value)}>
              <SelectTrigger className={triggerClass} aria-label="Role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {roleFilterOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value} className={selectItemClass}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      }
    />
  );
}
