import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

interface AdvisoryInheritedBannerProps {
  fromName?: string | null;
  fromEmployeeId?: string | null;
  inheritedAt?: string | null;
  className?: string;
}

function formatDate(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-PH", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * Shown inside the advisory card when EnrollPro (or a departure hand-over)
 * moved this advisory to the current teacher. The section, learners and
 * prior-term grades are already inherited — this only explains why.
 */
export function AdvisoryInheritedBanner({
  fromName,
  fromEmployeeId,
  inheritedAt,
  className,
}: AdvisoryInheritedBannerProps) {
  if (!fromName) return null;
  const date = formatDate(inheritedAt);

  return (
    <div
      data-testid="advisory-inherited-banner"
      className={cn(
        "flex items-start gap-2.5 rounded-lg border border-primary/20 bg-primary/5 px-3 py-2.5",
        className,
      )}
    >
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-xs font-semibold text-foreground">Advisory inherited</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
          Handed over from{" "}
          <span className="font-medium text-foreground">{fromName}</span>
          {fromEmployeeId ? ` (${fromEmployeeId})` : ""}
          {date ? ` on ${date}` : ""}. Learners and prior-term grades carry over
          automatically.
        </p>
      </div>
    </div>
  );
}
