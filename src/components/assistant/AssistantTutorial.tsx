import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, RotateCcw, X } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { TUTORIAL_STEPS, type TutorialStep } from "@/lib/assistantTutorial";
import { Mascot } from "./Mascot";
import { SpotlightImage } from "./SpotlightImage";

interface AssistantTutorialProps {
  /** Called when the tour is finished or skipped. */
  onClose: (completed: boolean) => void;
}

/**
 * Full-screen, screenshot-based guided tour.
 *
 * Each screenshot is blurred/dimmed except for a percentage-based spotlight,
 * so the highlight scales from a phone to a wide monitor. The big mascot types
 * the message, then switches to the step's reaction.
 */
export default function AssistantTutorial({ onClose }: AssistantTutorialProps) {
  const [index, setIndex] = useState(0);
  const closed = useRef(false);
  const step = TUTORIAL_STEPS[index];
  const isLast = index === TUTORIAL_STEPS.length - 1;

  const closeOnce = useCallback(
    (completed: boolean) => {
      if (closed.current) return;
      closed.current = true;
      onClose(completed);
    },
    [onClose],
  );

  const next = useCallback(() => {
    if (isLast) {
      closeOnce(true);
      return;
    }
    setIndex((current) => Math.min(current + 1, TUTORIAL_STEPS.length - 1));
  }, [isLast, closeOnce]);

  const back = useCallback(() => {
    setIndex((current) => Math.max(0, current - 1));
  }, []);

  const replay = useCallback(() => setIndex(0), []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight") next();
      if (event.key === "ArrowLeft") back();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [next, back]);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) closeOnce(false);
      }}
    >
      <DialogContent
        showCloseButton={false}
        className={cn(
          "!inset-0 !left-0 !top-0 !h-dvh !w-screen !max-w-none !translate-x-0 !translate-y-0",
          "flex flex-col gap-0 overflow-y-auto rounded-none border-0 bg-transparent p-0 ring-0 sm:!max-w-none",
          "data-open:slide-in-from-bottom-2 data-closed:slide-out-to-bottom-2",
        )}
      >
        <div
          className="pointer-events-none fixed inset-0 z-0 bg-background/30 backdrop-blur-sm"
          aria-hidden="true"
        />

        <DialogTitle className="sr-only">SMART Buddy quick tour</DialogTitle>
        <DialogDescription className="sr-only">
          A guided tour of the teacher portal with SMART Buddy.
        </DialogDescription>

        <div className="relative z-10 flex min-h-0 flex-1 flex-col">
          <header className="sticky top-0 z-20 flex shrink-0 items-center justify-between gap-3 border-b border-border bg-card/80 px-4 py-3 backdrop-blur sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="relative flex h-9 w-9 shrink-0 items-center justify-center">
              <span className="absolute inset-0 rounded-full bg-primary/10 blur-md" aria-hidden="true" />
              <Mascot state="idle" className="relative h-9 w-9" label="" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold leading-tight text-foreground">SMART Buddy</p>
              <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                Quick tour
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            <span className="hidden text-[11px] font-medium text-muted-foreground sm:inline">
              Step {index + 1} of {TUTORIAL_STEPS.length}
            </span>
            <span className="text-[11px] font-medium text-muted-foreground sm:hidden">
              {index + 1}/{TUTORIAL_STEPS.length}
            </span>
            <button
              type="button"
              onClick={() => closeOnce(false)}
              className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[11px] font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Skip tour</span>
              <span className="sm:hidden">Skip</span>
            </button>
          </div>
        </header>

        <div className="flex flex-1 items-start justify-center px-3 py-4 sm:px-6 sm:py-6 lg:items-center">
          <TutorialStepView
            key={step.id}
            step={step}
            index={index}
            isLast={isLast}
            onNext={next}
            onBack={back}
            onReplay={replay}
          />
        </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function TutorialStepView({
  step,
  index,
  isLast,
  onNext,
  onBack,
  onReplay,
}: {
  step: TutorialStep;
  index: number;
  isLast: boolean;
  onNext: () => void;
  onBack: () => void;
  onReplay: () => void;
}) {
  if (step.kind === "finish") {
    return <FinishStep step={step} onNext={onNext} onReplay={onReplay} />;
  }

  return (
    <TourStep
      step={step}
      index={index}
      isLast={isLast}
      onNext={onNext}
      onBack={onBack}
    />
  );
}

function TourStep({
  step,
  index,
  isLast,
  onNext,
  onBack,
}: {
  step: TutorialStep;
  index: number;
  isLast: boolean;
  onNext: () => void;
  onBack: () => void;
}) {
  const [typedDone, setTypedDone] = useState(false);
  const onTyped = useCallback(() => setTypedDone(true), []);
  const mood = typedDone ? (step.mood ?? "idle") : "speaking";

  return (
    <div className="flex w-full max-w-6xl flex-col gap-4 lg:flex-row lg:items-center lg:gap-8 xl:max-w-7xl">
      <div className="w-full lg:w-[62%]">
        <SpotlightImage
          src={`tutorial/${step.image}`}
          alt={`Screenshot of ${step.title}`}
          highlight={step.highlight}
          className="rounded-2xl shadow-2xl"
        />
      </div>

      <div className="flex w-full items-start gap-3 lg:w-[38%] lg:flex-col lg:items-stretch lg:gap-4">
        <div className="relative shrink-0 lg:self-center">
          <div
            className="absolute inset-0 rounded-full bg-primary/15 blur-2xl"
            aria-hidden="true"
          />
          <Mascot
            state={mood}
            className="relative h-32 w-32 drop-shadow-[0_18px_24px_rgba(0,0,0,0.2)] sm:h-36 sm:w-36 lg:h-52 lg:w-52"
            label=""
          />
          <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full border border-border bg-card px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-muted-foreground shadow-sm">
            SMART Buddy
          </span>
        </div>

        <div className="relative min-w-0 flex-1 rounded-2xl rounded-tl-md border border-border bg-card p-3.5 shadow-sm lg:rounded-2xl lg:p-5">
          <p className="text-[10px] font-bold uppercase tracking-wide text-primary">
            {step.title}
          </p>
          <TypewriterText key={step.id} text={step.speech} onComplete={onTyped} />

          <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-3">
            <div className="flex items-center gap-1" aria-label="Tour progress">
              {TUTORIAL_STEPS.map((item, dotIndex) => (
                <span
                  key={item.id}
                  aria-hidden="true"
                  className={cn(
                    "h-1.5 rounded-full transition-all duration-200",
                    dotIndex === index ? "w-5 bg-primary" : "w-1.5 bg-border",
                  )}
                />
              ))}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {index > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 rounded-lg px-2 text-xs"
                  onClick={onBack}
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Back</span>
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                className="h-8 rounded-lg px-3 text-xs"
                onClick={onNext}
              >
                {isLast ? "Open the FAQ" : "Next"}
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function TypewriterText({
  text,
  onComplete,
}: {
  text: string;
  onComplete: () => void;
}) {
  const reducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const [count, setCount] = useState(reducedMotion ? text.length : 0);
  const completed = useRef(false);

  useEffect(() => {
    if (count >= text.length) {
      if (!completed.current) {
        completed.current = true;
        onComplete();
      }
      return;
    }
    const timer = window.setTimeout(() => {
      setCount((current) => Math.min(current + 1, text.length));
    }, 12);
    return () => window.clearTimeout(timer);
  }, [count, text.length, onComplete]);

  const done = count >= text.length;

  return (
    <div className="mt-1.5">
      <p className="sr-only" aria-live="polite">
        {done ? text : ""}
      </p>
      <p
        className="min-h-[4.5rem] text-[13px] leading-relaxed text-muted-foreground sm:text-sm"
        aria-hidden="true"
      >
        {text.slice(0, count)}
        {!done && (
          <span className="ml-0.5 inline-block h-3.5 w-1 animate-pulse bg-primary align-[-1px]" />
        )}
      </p>
    </div>
  );
}

function FinishStep({
  step,
  onNext,
  onReplay,
}: {
  step: TutorialStep;
  onNext: () => void;
  onReplay: () => void;
}) {
  return (
    <div className="flex w-full max-w-2xl flex-col items-center px-2 text-center">
      <div className="relative">
        <div className="absolute inset-0 rounded-full bg-primary/15 blur-3xl" aria-hidden="true" />
        <span className="absolute left-2 top-6 h-2.5 w-2.5 animate-bounce rounded-full bg-primary/70 [animation-delay:-0.3s]" aria-hidden="true" />
        <span className="absolute right-3 top-12 h-2 w-2 animate-bounce rounded-full bg-secondary [animation-delay:-0.15s]" aria-hidden="true" />
        <span className="absolute -left-2 bottom-10 h-1.5 w-1.5 animate-bounce rounded-full bg-accent" aria-hidden="true" />
        <Mascot
          state="celebrating"
          className="relative h-44 w-44 sm:h-60 sm:w-60"
          label="SMART Buddy celebrating"
        />
      </div>

      <h2 className="mt-2 text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
        {step.title}
      </h2>
      <p className="mt-2 max-w-md text-sm leading-relaxed text-muted-foreground">
        {step.speech}
      </p>

      <div className="mt-5 flex flex-col gap-2 sm:flex-row">
        <Button type="button" size="lg" className="rounded-xl" onClick={onNext}>
          Open the FAQ
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="rounded-xl"
          onClick={onReplay}
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          Replay tour
        </Button>
      </div>

      <p className="mt-4 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
        No AI · works offline · built into SMART
      </p>
    </div>
  );
}
