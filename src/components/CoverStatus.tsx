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

function formatLeaveDate(value: string | null): string {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** Owner card badge: a single inline pill; the detail line lives in the card body. */
export function CoverBadge({ cover }: { cover: ClassCover }) {
  return (
    <Badge
      className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.1em] text-amber-700"
      title={`A substitute is covering this class: ${cover.teacherName} ${coverUntilLabel(cover.until)}.`}
    >
      ON LEAVE
    </Badge>
  );
}

/** Owner detail line under the section: `Covered by Maria Santos · until 15 Dec`. */
export function CoverDetailLine({ cover }: { cover: ClassCover }) {
  return (
    <p className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-muted px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">
      <UserRoundCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">
        Covered by <span className="text-foreground">{cover.teacherName}</span> · {coverUntilLabel(cover.until)}
      </span>
    </p>
  );
}

/** Owner banner on the class record header. */
export function CoverStatusBanner({ cover }: { cover: ClassCover }) {
  return (
    <div
      role="status"
      data-testid="cover-banner"
      className="flex items-start gap-3 border-t border-border bg-muted px-4 py-3.5 text-foreground"
    >
      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-background text-muted-foreground">
        <CalendarClock className="h-4 w-4" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <p className="text-sm font-semibold leading-tight">You are on leave</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
          {cover.teacherName} is covering this class {coverUntilLabel(cover.until)}.
        </p>
      </div>
    </div>
  );
}

/** Substitute card badge: a single inline pill. */
export function CoveringBadge({ covering }: { covering: ClassCovering }) {
  return (
    <Badge
      className="rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.1em] text-primary"
      title={`You are covering this class for ${covering.ownerName} ${coverUntilLabel(covering.until)}.`}
    >
      COVERING
    </Badge>
  );
}

/** Substitute detail line under the section. */
export function CoveringDetailLine({ covering }: { covering: ClassCovering }) {
  return (
    <p className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-muted px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">
      <UserRoundCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">
        Covering for <span className="text-foreground">{covering.ownerName}</span> · {coverUntilLabel(covering.until)}
      </span>
    </p>
  );
}

/** Substitute banner on the class record header. */
export function CoveringBanner({ covering }: { covering: ClassCovering }) {
  return (
    <div
      role="status"
      data-testid="covering-banner"
      className="flex items-start gap-3 border-t border-border bg-muted px-4 py-3.5 text-foreground"
    >
      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-background text-muted-foreground">
        <CalendarClock className="h-4 w-4" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <p className="text-sm font-semibold leading-tight">You are covering this class</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
          Grades belong to {covering.ownerName} · {coverUntilLabel(covering.until)}.
        </p>
      </div>
    </div>
  );
}

/** History of what a substitute recorded, shown to the owner after the cover. */
export function CoverActivityNote({
  entries,
}: {
  entries: Array<{ teacherName: string; from: string | null; until: string | null; cells: number }>;
}) {
  const withCells = entries.filter((entry) => entry.cells > 0);
  if (withCells.length === 0) return null;
  return (
    <div
      role="status"
      data-testid="cover-activity"
      className="flex items-start gap-3 border-t border-border bg-muted px-4 py-3.5 text-foreground"
    >
      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-background text-muted-foreground">
        <UserRoundCheck className="h-4 w-4" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <p className="text-sm font-semibold leading-tight">Cover activity</p>
        {withCells.map((entry, index) => (
          <p key={`${entry.teacherName}-${index}`} className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {entry.teacherName} recorded {entry.cells} score{entry.cells === 1 ? "" : "s"} ·{" "}
            {formatLeaveDate(entry.from)} – {formatLeaveDate(entry.until)}
          </p>
        ))}
      </div>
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
