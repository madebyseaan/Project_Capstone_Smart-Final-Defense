import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { X } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { FAQ_ENTRIES } from "@/lib/assistantFaq";
import { AssistantFaqView } from "./AssistantFaqView";
import { Mascot, type MascotState } from "./Mascot";

const AssistantTutorial = lazy(() => import("./AssistantTutorial"));

const HINT_KEY = "smart_assistant_hint_seen";
const TOUR_KEY = "smart_assistant_tour_seen";
const EPHEMERAL_STATES = new Set<MascotState>([
  "waving",
  "answer-found",
  "celebrating",
  "cool",
  "thumbs-up",
  "love",
  "surprised",
  "locked",
  "thinking",
]);

function readTourSeen(): boolean {
  try {
    return localStorage.getItem(TOUR_KEY) === "1";
  } catch {
    return false;
  }
}

function markTourSeen(): void {
  try {
    localStorage.setItem(TOUR_KEY, "1");
  } catch {
    // Ignore unavailable storage.
  }
}

/**
 * Floating SMART Buddy widget for the teacher portal.
 *
 * FAQ only, by design: every answer ships in the client bundle, so the
 * assistant works with no API key, no AI account, and no network. The panel
 * stays in the right rail; selecting a question expands its screenshot and
 * explanation inline.
 */
export default function SmartAssistant() {
  const [open, setOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [activity, setActivity] = useState<MascotState>("idle");
  const [launcherHovered, setLauncherHovered] = useState(false);
  const [showHint, setShowHint] = useState(() => {
    try {
      return localStorage.getItem(HINT_KEY) !== "1";
    } catch {
      return false;
    }
  });

  // A short-lived reaction always settles back to idle.
  useEffect(() => {
    if (!EPHEMERAL_STATES.has(activity)) return;
    const timer = window.setTimeout(() => {
      setActivity((current) => (current === activity ? "idle" : current));
    }, 2200);
    return () => window.clearTimeout(timer);
  }, [activity]);

  // Rest the mascot when the corner has been quiet for a while.
  useEffect(() => {
    if (open || tourOpen || activity === "sleeping") return;
    const timer = window.setTimeout(() => setActivity("sleeping"), 60_000);
    return () => window.clearTimeout(timer);
  }, [open, tourOpen, activity]);

  const dismissHint = useCallback(() => {
    setShowHint(false);
    try {
      localStorage.setItem(HINT_KEY, "1");
    } catch {
      // Ignore unavailable storage.
    }
  }, []);

  const startTour = useCallback(() => {
    dismissHint();
    setOpen(false);
    setTourOpen(true);
    setActivity("idle");
  }, [dismissHint]);

  const finishTour = useCallback((completed: boolean) => {
    markTourSeen();
    setTourOpen(false);
    setOpen(true);
    setActivity(completed ? "celebrating" : "waving");
  }, []);

  const openAssistant = () => {
    dismissHint();
    setLauncherHovered(false);
    if (!readTourSeen()) {
      setOpen(false);
      setTourOpen(true);
      setActivity("idle");
      return;
    }
    setOpen(true);
    setActivity("waving");
  };

  const closeAssistant = useCallback(() => {
    setOpen(false);
    setActivity("idle");
  }, []);

  const wake = () => {
    if (!open && !tourOpen && activity === "sleeping") setActivity("waving");
  };

  const launcherMood: MascotState = launcherHovered ? "waving" : activity;

  return (
    <>
      <div className="fixed bottom-[calc(env(safe-area-inset-bottom)+5.25rem)] right-3 z-40 lg:bottom-6 lg:right-6">
        {showHint && !launcherHovered && (
          <div className="absolute bottom-[calc(100%+0.625rem)] right-0 w-[min(18rem,calc(100vw-2rem))] rounded-2xl border border-border bg-card p-3.5 shadow-xl">
            <button
              type="button"
              onClick={dismissHint}
              className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              aria-label="Dismiss assistant hint"
            >
              <X className="h-3.5 w-3.5" />
            </button>
            <p className="pr-5 text-xs font-semibold text-foreground">Hi, I'm SMART Buddy!</p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
              Tap me for a quick tour, or search the FAQ for grades, attendance, and forms. No AI
              needed.
            </p>
            <span className="absolute -bottom-1.5 right-5 h-3 w-3 rotate-45 border-b border-r border-border bg-card" />
          </div>
        )}

        <button
          type="button"
          onClick={openAssistant}
          onMouseEnter={() => {
            setLauncherHovered(true);
            wake();
          }}
          onMouseLeave={() => setLauncherHovered(false)}
          onFocus={() => {
            setLauncherHovered(true);
            wake();
          }}
          onBlur={() => setLauncherHovered(false)}
          aria-label="Open SMART Assistant"
          aria-haspopup="dialog"
          aria-expanded={open || tourOpen}
          title="SMART Buddy — FAQ help"
          className="relative flex h-[88px] w-[88px] origin-bottom items-center justify-center rounded-full bg-transparent transition-transform duration-300 ease-out hover:scale-[1.45] focus-visible:scale-[1.45] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:h-[104px] sm:w-[104px]"
        >
          <span
            className="absolute inset-2 rounded-full bg-primary/10 blur-xl"
            aria-hidden="true"
          />
          <span className="relative block h-full w-full">
            <Mascot
              state={launcherMood}
              className="h-full w-full drop-shadow-[0_14px_20px_rgba(0,0,0,0.16)]"
              label=""
            />
          </span>
        </button>
      </div>

      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) setActivity("idle");
        }}
      >
        <DialogContent
          showCloseButton={false}
          className={cn(
            "!left-0 !top-[calc(env(safe-area-inset-top)+3.5rem)] !translate-x-0 !translate-y-0",
            "bottom-0 right-0 flex h-auto w-full max-w-none flex-col gap-0 overflow-hidden rounded-t-2xl rounded-b-none border border-border bg-card p-0 shadow-2xl",
            "sm:!left-auto sm:!right-6 sm:!top-auto sm:bottom-6 sm:h-[min(680px,calc(100dvh-6rem))] sm:w-[min(460px,calc(100vw-3rem))] sm:!max-w-[460px] sm:rounded-2xl sm:border",
            "data-open:slide-in-from-bottom-2 data-closed:slide-out-to-bottom-2",
          )}
        >
          <div className="flex items-start gap-3 border-b border-border bg-primary/[0.04] px-4 py-4">
            <div className="relative flex h-20 w-20 shrink-0 items-center justify-center lg:h-24 lg:w-24">
              <span
                className="absolute inset-1 rounded-full bg-primary/10 blur-xl"
                aria-hidden="true"
              />
              <Mascot
                state={activity}
                className="relative h-20 w-20 drop-shadow-[0_10px_14px_rgba(0,0,0,0.16)] lg:h-24 lg:w-24"
                label=""
              />
            </div>
            <div className="min-w-0 flex-1">
              <DialogTitle className="text-base font-bold leading-tight text-foreground">
                SMART Buddy
              </DialogTitle>
              <DialogDescription className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                Hi! I'm your SMART helper. Search below or take the quick tour.
              </DialogDescription>
            </div>
            <button
              type="button"
              onClick={closeAssistant}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              aria-label="Close SMART Assistant"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <AssistantFaqView
            onMascot={setActivity}
            onNavigate={closeAssistant}
            onStartTour={startTour}
            answerCount={FAQ_ENTRIES.length}
          />
        </DialogContent>
      </Dialog>

      {tourOpen && (
        <Suspense
          fallback={
            <div
              role="status"
              aria-label="Loading SMART Buddy tour"
              className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-background/70 backdrop-blur-md"
            >
              <Mascot state="thinking" className="h-24 w-24" label="" />
              <p className="text-xs font-medium text-muted-foreground">Loading the quick tour…</p>
            </div>
          }
        >
          <AssistantTutorial onClose={finishTour} />
        </Suspense>
      )}
    </>
  );
}
