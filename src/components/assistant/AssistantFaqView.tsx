import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  BookOpen,
  ChevronDown,
  ClipboardCheck,
  FileText,
  GraduationCap,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Mascot, type MascotState } from "./Mascot";
import { SpotlightImage } from "./SpotlightImage";
import {
  FAQ_CATEGORIES,
  searchFaqs,
  type FaqCategoryId,
  type FaqEntry,
} from "@/lib/assistantFaq";

const CATEGORY_ICON: Record<FaqCategoryId, typeof BookOpen> = {
  grading: GraduationCap,
  attendance: ClipboardCheck,
  advisory: Users,
  records: FileText,
  sync: RefreshCw,
  account: ShieldCheck,
};

const ANSWER_MOOD: Partial<Record<string, MascotState>> = {
  "grades-locked": "locked",
  "account-session": "locked",
  "grades-edit-request": "thinking",
  "sync-offline": "searching",
  "assistant-how-it-works": "cool",
};

interface AssistantFaqViewProps {
  /** Let the parent mascot react to searching, answers, and empty results. */
  onMascot: (state: MascotState) => void;
  /** Close the panel when an in-app shortcut is followed. */
  onNavigate: () => void;
  /** Launch the screenshot tour from the prominent banner. */
  onStartTour: () => void;
  answerCount: number;
}

export function AssistantFaqView({
  onMascot,
  onNavigate,
  onStartTour,
  answerCount,
}: AssistantFaqViewProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<FaqCategoryId | "all">("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const results = useMemo(() => searchFaqs(query, category), [query, category]);
  const hasQuery = query.trim().length > 0;

  const toggle = (entry: FaqEntry) => {
    const willOpen = openId !== entry.id;
    setOpenId(willOpen ? entry.id : null);
    if (willOpen) {
      onMascot(ANSWER_MOOD[entry.id] ?? "answer-found");
      window.setTimeout(() => {
        document
          .getElementById(`faq-item-${entry.id}`)
          ?.scrollIntoView({ block: "start", behavior: "smooth" });
      }, 80);
    }
  };

  const chooseCategory = (id: FaqCategoryId | "all") => {
    setCategory(id);
    setOpenId(null);
    onMascot("cool");
    listRef.current?.scrollTo({ top: 0 });
  };

  const handleQueryChange = (value: string) => {
    setQuery(value);
    setOpenId(null);
    const trimmed = value.trim();
    if (!trimmed) {
      onMascot("listening");
      return;
    }
    const matches = searchFaqs(trimmed, category);
    onMascot(matches.length > 0 ? "searching" : "confused");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-3 border-b border-border bg-card px-4 pb-3 pt-3">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={query}
            onChange={(event) => handleQueryChange(event.target.value)}
            onFocus={() => onMascot("listening")}
            onBlur={() => onMascot(hasQuery && results.length === 0 ? "not-found" : "idle")}
            placeholder="Search grades, locks, attendance…"
            aria-label="Search frequently asked questions"
            className="h-11 rounded-xl bg-background pl-9 pr-9 text-sm [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none"
            autoFocus
          />
          {hasQuery && (
            <button
              type="button"
              onClick={() => handleQueryChange("")}
              className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              aria-label="Clear search"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5" role="group" aria-label="FAQ categories">
          <CategoryPill
            active={category === "all"}
            onClick={() => chooseCategory("all")}
            label="All"
          />
          {FAQ_CATEGORIES.map((item) => (
            <CategoryPill
              key={item.id}
              active={category === item.id}
              onClick={() => chooseCategory(item.id)}
              label={item.label}
            />
          ))}
        </div>
      </div>

      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
        {results.length === 0 ? (
          <EmptyState query={query} onClear={() => handleQueryChange("")} />
        ) : (
          <>
            {!hasQuery && category === "all" && (
              <button
                type="button"
                onClick={onStartTour}
                className="mb-3 flex w-full items-center gap-3 rounded-2xl border border-primary/30 bg-primary/[0.07] p-3 text-left transition-colors hover:border-primary/50 hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                <div className="relative h-16 w-16 shrink-0">
                  <span
                    className="absolute inset-0 rounded-full bg-primary/15 blur-lg"
                    aria-hidden="true"
                  />
                  <Mascot state="cool" className="relative h-16 w-16" label="" />
                </div>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold text-foreground">
                    Take the 60-second tour
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                    See where everything is — one screenshot at a time.
                  </span>
                </span>
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm">
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </span>
              </button>
            )}

            <p className="mb-2 text-[11px] font-medium text-muted-foreground" aria-live="polite">
              {hasQuery
                ? `${results.length} ${results.length === 1 ? "answer" : "answers"} for “${query.trim()}”`
                : `${answerCount} answers · no AI needed`}
            </p>

            <div className="space-y-2">
              {results.map((entry) => {
                const Icon = CATEGORY_ICON[entry.category];
                const open = openId === entry.id;
                return (
                  <div
                    key={entry.id}
                    id={`faq-item-${entry.id}`}
                    className={cn(
                      "overflow-hidden rounded-xl border bg-card transition-colors",
                      open ? "border-primary/40 shadow-sm" : "border-border",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => toggle(entry)}
                      aria-expanded={open}
                      aria-controls={`faq-answer-${entry.id}`}
                      className="flex w-full items-start gap-2.5 px-3 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40"
                    >
                      <span
                        className={cn(
                          "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
                          open ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
                        )}
                      >
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                      <span className="min-w-0 flex-1 text-[13px] font-semibold leading-snug text-foreground">
                        {entry.question}
                      </span>
                      <ChevronDown
                        className={cn(
                          "mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200",
                          open && "rotate-180 text-primary",
                        )}
                        aria-hidden="true"
                      />
                    </button>

                    {open && (
                      <div
                        id={`faq-answer-${entry.id}`}
                        className="border-t border-border bg-muted/20 px-3 pb-3 pt-2.5"
                      >
                        {entry.example && (
                          <figure className="mb-3 overflow-hidden rounded-xl border border-border bg-background">
                            <SpotlightImage
                              src={entry.example.image}
                              alt={entry.example.alt}
                              highlight={entry.example.highlight}
                              className="rounded-none border-0 shadow-none"
                            />
                            <figcaption className="px-2.5 py-2 text-[10px] leading-snug text-muted-foreground">
                              <span className="font-semibold text-foreground">Example: </span>
                              {entry.example.caption}
                            </figcaption>
                          </figure>
                        )}

                        <div className="space-y-2">
                          {entry.answer.map((paragraph, index) => (
                            <p key={index} className="text-[13px] leading-relaxed text-muted-foreground">
                              {paragraph}
                            </p>
                          ))}
                        </div>

                        {entry.link && (
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            <Link
                              to={entry.link.href}
                              onClick={onNavigate}
                              className={cn(
                                buttonVariants({ variant: "outline", size: "sm" }),
                                "h-8 rounded-lg text-xs",
                              )}
                            >
                              {entry.link.label}
                            </Link>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <p className="mt-4 px-1 text-center text-[10px] leading-relaxed text-muted-foreground">
              Answers follow SMART's current workflow. Official DepEd policies still come from
              your school head.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function CategoryPill({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "shrink-0 rounded-full border px-3 py-1.5 text-[11px] font-semibold transition-colors",
        active
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      {label}
    </button>
  );
}

function EmptyState({ query, onClear }: { query: string; onClear: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center px-2 py-10 text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-muted">
        <BookOpen className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
      </div>
      <p className="text-sm font-semibold text-foreground">
        No FAQ matched{query ? ` “${query.trim()}”` : ""}
      </p>
      <p className="mt-1 max-w-[16rem] text-xs leading-relaxed text-muted-foreground">
        Try a shorter phrase like “grade lock”, “SF9”, or “attendance”, or browse a category
        above.
      </p>
      {query && (
        <button
          type="button"
          onClick={onClear}
          className={cn(
            buttonVariants({ variant: "outline", size: "sm" }),
            "mt-4 h-8 rounded-lg text-xs",
          )}
        >
          Clear search
        </button>
      )}
    </div>
  );
}
