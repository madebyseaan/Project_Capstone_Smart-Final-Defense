import { CalendarClock, UserRoundCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { ClassCover, ClassCovering } from "@/lib/api";

/**
 * Cover copy is deliberately distinct from reassignment copy:
 *  - cover:        "Covering for" / "Covered by" / "ON LEAVE"
 *  - reassignment: "Inherited from" (InheritedGradesNotice, untouched)
 * A cover never transfers ownership, so it must never read as "inherited".
 */
export function coverUntilLabel(until: string | null | undefined): string {
  if (!until) return "until further notice";
  const parsed = new Date(until);
  if (Number.isNaN(parsed.getTime())) return "until further notice";
  return `until ${parsed.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`;
}

/** Owner card badge + line: `ON LEAVE` / `Covered by Maria Santos / until 15 Dec`. */
export function CoverBadge({ cover }: { cover: ClassCover }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid="cover-badge">
      <Badge
        className="rounded-full border border-border bg-secondary px-3 py-1 text-[10px] font-bold uppercase tracking-[0.1em] text-secondary-foreground"
        title="A substitute teacher is covering this class temporarily."
      >
        ON LEAVE
      </Badge>
      <span className="text-[11px] font-medium text-foreground">
        Covered by {cover.teacherName} · {coverUntilLabel(cover.until)}
      </span>
    </span>
  );
}

/** Owner banner on the class record header. */
export function CoverStatusBanner({ cover }: { cover: ClassCover }) {
  return (
    <div
      role="status"
      data-testid="cover-banner"
      className="flex items-start gap-3 border-t border-border bg-muted px-4 py-3 text-sm text-foreground"
    >
      <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <p>
        <span className="font-semibold">You are on leave.</span>{" "}
        {cover.teacherName} is covering this class {coverUntilLabel(cover.until)}.
      </p>
    </div>
  );
}

/** Substitute card badge + line: `COVERING` / `Covering for Roberto Alcantara / until 15 Dec`. */
export function CoveringBadge({ covering }: { covering: ClassCovering }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid="covering-badge">
      <Badge className="rounded-full border border-border bg-secondary px-3 py-1 text-[10px] font-bold uppercase tracking-[0.1em] text-secondary-foreground">
        COVERING
      </Badge>
      <span className="text-[11px] font-medium text-foreground">
        Covering for {covering.ownerName} · {coverUntilLabel(covering.until)}
      </span>
    </span>
  );
}

/** Substitute banner on the class record header. */
export function CoveringBanner({ covering }: { covering: ClassCovering }) {
  return (
    <div
      role="status"
      data-testid="covering-banner"
      className="flex items-start gap-3 border-t border-border bg-muted px-4 py-3 text-sm text-foreground"
    >
      <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <p>
        <span className="font-semibold">You are covering this class.</span>{" "}
        Grades belong to {covering.ownerName} · {coverUntilLabel(covering.until)}.
      </p>
    </div>
  );
}

/** Admin class-assignment row: compact cover cell. */export function AdminCoverCell({ cover }: { cover: ClassCover | null | undefined }) {
  if (!cover) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-foreground" data-testid="admin-cover-cell">
      <UserRoundCheck className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="truncate">{cover.teacherName}</span>
      <span className="text-foreground">· {coverUntilLabel(cover.until)}</span>
    </span>
  );
}
