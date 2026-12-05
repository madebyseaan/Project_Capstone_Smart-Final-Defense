/**
 * ScheduleViewToggle — the teacher's Saved | Proposed control.
 *
 * Saved is the permanent default; Proposed only exists while ATLAS reports a
 * shared draft for the active term. A dot marks a draft the teacher has not
 * opened yet (`draftMarker`). Plain words, large tap targets, no pop-ups.
 */
import { cn } from "@/lib/utils";

export type ScheduleView = "saved" | "proposed";

interface ScheduleViewToggleProps {
  value: ScheduleView;
  onChange: (value: ScheduleView) => void;
  /** A shared draft exists for the active term. */
  proposedAvailable: boolean;
  /** The shared draft's marker is new to this teacher. */
  hasNewProposal?: boolean;
  className?: string;
}

export default function ScheduleViewToggle({
  value,
  onChange,
  proposedAvailable,
  hasNewProposal = false,
  className,
}: ScheduleViewToggleProps) {
  const optionClass = (active: boolean) =>
    cn(
      "inline-flex min-h-12 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors lg:min-h-0 lg:py-1.5",
      active
        ? "bg-primary text-primary-foreground"
        : "text-muted-foreground hover:bg-muted hover:text-foreground",
    );

  return (
    <div
      role="group"
      aria-label="Schedule view"
      className={cn("inline-flex items-center gap-0.5 rounded-full border border-border bg-background p-0.5", className)}
    >
      <button
        type="button"
        aria-pressed={value === "saved"}
        onClick={() => onChange("saved")}
        className={optionClass(value === "saved")}
      >
        Saved
      </button>
      <button
        type="button"
        aria-pressed={value === "proposed"}
        onClick={() => onChange("proposed")}
        disabled={!proposedAvailable}
        title={proposedAvailable ? undefined : "No proposed schedule for this term"}
        className={cn(
          optionClass(value === "proposed"),
          !proposedAvailable && "cursor-not-allowed opacity-50 hover:bg-transparent hover:text-muted-foreground",
        )}
      >
        Proposed
        {hasNewProposal && proposedAvailable && (
          <>
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-amber-500" />
            <span className="sr-only">New proposal available</span>
          </>
        )}
      </button>
    </div>
  );
}
