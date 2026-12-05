import type { ReactNode } from "react";
import {
  Activity,
  AlertTriangle,
  Bot,
  ClipboardCheck,
  Download,
  Edit3,
  Eye,
  FileText,
  FolderOpen,
  GraduationCap,
  Info,
  LogIn,
  LogOut,
  Monitor,
  Plug,
  Plus,
  Settings,
  Smartphone,
  Tablet,
  Trash2,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Dash } from "@/components/data-table";

export const actionLabels: Record<string, string> = {
  create: "Created",
  update: "Updated",
  delete: "Deleted",
  login: "Login",
  logout: "Logout",
  config: "Configured",
  view: "Viewed",
  export: "Exported",
};

export const actionIcons: Record<string, ReactNode> = {
  create: <Plus className="w-3.5 h-3.5" />,
  update: <Edit3 className="w-3.5 h-3.5" />,
  delete: <Trash2 className="w-3.5 h-3.5" />,
  login: <LogIn className="w-3.5 h-3.5" />,
  logout: <LogOut className="w-3.5 h-3.5" />,
  config: <Settings className="w-3.5 h-3.5" />,
  view: <Eye className="w-3.5 h-3.5" />,
  export: <Download className="w-3.5 h-3.5" />,
};

export const roleLabels: Record<string, string> = {
  ADMIN: "Administrator",
  TEACHER: "Teacher",
  REGISTRAR: "Registrar",
  UNKNOWN: "Unknown user",
};

export function formatRole(role?: string | null): string {
  if (!role) return "Unknown user";
  return roleLabels[role.toUpperCase()] ?? role;
}

export type AuditCategoryKey =
  | "grades"
  | "attendance"
  | "records"
  | "accounts"
  | "auth"
  | "forms"
  | "integrations"
  | "system"
  | "other";

export const auditCategories: Array<{ value: AuditCategoryKey; label: string }> = [
  { value: "grades", label: "Grades & corrections" },
  { value: "attendance", label: "Attendance" },
  { value: "records", label: "Class records & students" },
  { value: "accounts", label: "Users & accounts" },
  { value: "auth", label: "Sign-ins & access" },
  { value: "forms", label: "Forms & exports" },
  { value: "integrations", label: "Sync & integrations" },
  { value: "system", label: "System settings" },
  { value: "other", label: "Other activity" },
];

export const auditCategoryLabels: Record<AuditCategoryKey, string> = auditCategories.reduce(
  (acc, category) => ({ ...acc, [category.value]: category.label }),
  {} as Record<AuditCategoryKey, string>
);

const auditCategoryIcons: Record<AuditCategoryKey, ReactNode> = {
  grades: <GraduationCap className="w-3.5 h-3.5" />,
  attendance: <ClipboardCheck className="w-3.5 h-3.5" />,
  records: <FolderOpen className="w-3.5 h-3.5" />,
  accounts: <Users className="w-3.5 h-3.5" />,
  auth: <LogIn className="w-3.5 h-3.5" />,
  forms: <FileText className="w-3.5 h-3.5" />,
  integrations: <Plug className="w-3.5 h-3.5" />,
  system: <Settings className="w-3.5 h-3.5" />,
  other: <Activity className="w-3.5 h-3.5" />,
};

const GRADE_TARGET_TYPES = new Set(["grade", "grades", "grade edit request", "gradeeditrequest"]);

/**
 * Maps a raw audit `targetType` into a stable category so admins can filter
 * without having to know the internal target names.
 */
export function resolveAuditCategory(targetType?: string): AuditCategoryKey {
  const type = (targetType ?? "").trim().toLowerCase();
  if (!type) return "other";
  if (GRADE_TARGET_TYPES.has(type)) return "grades";
  if (type.includes("attendance")) return "attendance";
  if (
    type.includes("auth") ||
    type.includes("sso") ||
    type.includes("login") ||
    type.includes("logout") ||
    type.includes("session")
  ) {
    return "auth";
  }
  if (
    type.includes("atlas") ||
    type.includes("aims") ||
    type.includes("enrollpro") ||
    type.includes("sync") ||
    type.includes("integration")
  ) {
    return "integrations";
  }
  if (
    type.includes("teacher archive") ||
    type.includes("class") ||
    type.includes("section") ||
    type.includes("student") ||
    type.includes("enroll") ||
    type.includes("eosy") ||
    type.includes("remedial") ||
    type.includes("external")
  ) {
    return "records";
  }
  if (
    type.includes("template") ||
    type.includes("form") ||
    type.includes("export") ||
    type.includes("import")
  ) {
    return "forms";
  }
  if (type.includes("user") || type.includes("account")) return "accounts";
  if (
    type.includes("setting") ||
    type.includes("system") ||
    type.includes("school year") ||
    type.includes("lock") ||
    type.includes("config") ||
    type.includes("grading") ||
    type.includes("transmut") ||
    type.includes("calendar") ||
    type.includes("label") ||
    type.includes("logo") ||
    type.includes("color scheme") ||
    type.includes("audit") ||
    type === "dev"
  ) {
    return "system";
  }
  return "other";
}

export function CategoryBadge({ targetType }: { targetType?: string }) {
  const key = resolveAuditCategory(targetType);
  return (
    <Badge
      variant="outline"
      className="bg-muted/60 text-muted-foreground border-border font-medium flex items-center gap-1 w-fit"
    >
      {auditCategoryIcons[key]}
      {auditCategoryLabels[key]}
    </Badge>
  );
}

export const severityConfig: Record<string, { icon: ReactNode; className: string; label: string }> = {
  info: { icon: <Info className="w-3.5 h-3.5" />, className: "bg-muted text-muted-foreground border-border", label: "Info" },
  warning: { icon: <AlertTriangle className="w-3.5 h-3.5" />, className: "bg-amber-50 text-amber-700 border-amber-200", label: "Warning" },
  critical: { icon: <AlertTriangle className="w-3.5 h-3.5" />, className: "bg-red-50 text-red-700 border-red-200", label: "Critical" },
};

const networkConfig: Record<string, string> = {
  Tailscale: "bg-violet-50 text-violet-700 border-violet-200",
  "School LAN": "bg-blue-50 text-blue-700 border-blue-200",
  Localhost: "bg-muted text-muted-foreground border-border",
  "Public Internet": "bg-amber-50 text-amber-700 border-amber-200",
  Unknown: "bg-muted text-muted-foreground border-border",
};

export function networkBadgeClass(network?: string): string {
  return networkConfig[network || "Unknown"] || networkConfig.Unknown;
}

export function deviceTypeIcon(deviceType?: string): ReactNode {
  switch (deviceType) {
    case "Mobile":
      return <Smartphone className="w-3.5 h-3.5" />;
    case "Tablet":
      return <Tablet className="w-3.5 h-3.5" />;
    case "Bot":
      return <Bot className="w-3.5 h-3.5" />;
    default:
      return <Monitor className="w-3.5 h-3.5" />;
  }
}

export function SeverityBadge({ severity }: { severity?: string }) {
  const cfg = severityConfig[severity || "info"] || severityConfig.info;
  return (
    <Badge variant="outline" className={`${cfg.className} font-medium flex items-center gap-1 w-fit`}>
      {cfg.icon}
      {cfg.label}
    </Badge>
  );
}

export function NetworkBadge({ network }: { network?: string }) {
  if (!network || network === "Unknown") return <Dash />;
  return (
    <Badge variant="outline" className={`${networkBadgeClass(network)} font-medium w-fit`}>
      {network}
    </Badge>
  );
}

export function OutcomeBadge({ outcome }: { outcome?: string }) {
  if (outcome !== "failure") return null;
  return (
    <Badge variant="outline" className="bg-red-50 text-red-700 border-red-200 font-medium w-fit">
      Failed
    </Badge>
  );
}

export function formatRelative(iso?: string): string {
  if (!iso) return "—";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const seconds = Math.floor((Date.now() - then) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function formatExactDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString();
}

export function avatarInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export const defaultActionIcon = <Activity className="w-3.5 h-3.5" />;
