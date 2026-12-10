import { CalendarClock } from "lucide-react";
import { cn } from "@/lib/utils";
import type { TermState, TermWindow } from "@/lib/api";

interface TermStateBannerProps {
  termState?: TermState | null;
  upcomingTerm?: TermWindow | null;
  compact?: boolean;
}

interface BannerCopy {
  title: string;
  description: string;
}

function copyFor(termState: TermState, upcomingTerm?: TermWindow | null): BannerCopy {
  const upcomingLabel = upcomingTerm
    ? `${upcomingTerm.displayLabel} starts ${upcomingTerm.startDate}`
    : null;

  switch (termState) {
    case "UPCOMING":
      return {
        title: "Term not yet active",
        description: upcomingLabel
          ? `${upcomingLabel}. Grades and attendance are locked until then.`
          : "Grades and attendance are locked until the term starts.",
      };
    case "BETWEEN_TERMS":
      return {
        title: "No term is active",
        description: upcomingLabel
          ? `${upcomingLabel}. Term-scoped writes are locked.`
          : "Term-scoped writes are locked.",
      };
    case "ENDED":
      return {
        title: "School year ended",
        description: "Term-scoped writes are locked. Published grades stay readable.",
      };
    case "UNSCHEDULED":
    case "UNKNOWN":
    default:
      return {
        title: "Term schedule unavailable",
        description: "Term-scoped writes are locked until EnrollPro can be verified.",
      };
  }
}

/**
 * Informational only: it never blocks a click. The server remains the write
 * authority (FIX-03b). Renders nothing for `ACTIVE` or a missing state so the
 * normal case has no layout shift.
 */
export function TermStateBanner({ termState, upcomingTerm, compact }: TermStateBannerProps) {
  if (!termState || termState === "ACTIVE") return null;

  const { title, description } = copyFor(termState, upcomingTerm);

  return (
    <div
      role="status"
      data-testid="term-state-banner"
      className={cn(
        "flex items-start gap-3 rounded-xl border border-border bg-muted/50 text-foreground",
        compact ? "px-3 py-2.5" : "px-4 py-3.5",
      )}
    >
      <CalendarClock
        aria-hidden="true"
        className={cn("mt-0.5 shrink-0 text-muted-foreground", compact ? "h-4 w-4" : "h-5 w-5")}
      />
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm font-semibold text-foreground">{title}</p>
        <p className={cn("text-muted-foreground", compact ? "text-xs" : "text-sm")}>
          {description}
        </p>
      </div>
    </div>
  );
}

export default TermStateBanner;
