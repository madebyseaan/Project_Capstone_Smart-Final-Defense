import { useState } from "react";
import { cn } from "@/lib/utils";
import { publicAsset } from "@/lib/publicAsset";
import type { SpotlightArea } from "@/lib/spotlight";
import { Mascot } from "./Mascot";

interface SpotlightImageProps {
  /** Path inside /public, e.g. "tutorial/01-dashboard.jpg". */
  src: string;
  alt: string;
  highlight?: SpotlightArea;
  className?: string;
  /** Show the small label chip attached to the spotlight. */
  showLabel?: boolean;
}

/**
 * Screenshot with everything blurred/dimmed except a percentage-based
 * spotlight. Used by the guided tour and by expanded FAQ answers.
 */
export function SpotlightImage({
  src,
  alt,
  highlight,
  className,
  showLabel = true,
}: SpotlightImageProps) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const url = publicAsset(src);

  return (
    <div
      className={cn(
        "relative w-full overflow-hidden rounded-xl border border-border bg-muted",
        className,
      )}
      style={{ aspectRatio: "1440 / 900" }}
    >
      {!loaded && !failed && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-muted-foreground">
          <Mascot state="typing" className="h-12 w-12" label="" />
          <span className="text-[10px] font-medium">Loading example…</span>
        </div>
      )}

      {failed ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-3 text-center">
          <Mascot state="error" className="h-12 w-12" label="" />
          <p className="text-[11px] font-semibold text-foreground">Example unavailable</p>
          <p className="text-[9px] leading-snug text-muted-foreground">
            Follow the written steps above.
          </p>
        </div>
      ) : (
        <>
          <img
            src={url}
            alt={alt}
            onLoad={() => setLoaded(true)}
            onError={() => {
              setFailed(true);
              setLoaded(true);
            }}
            loading="eager"
            decoding="async"
            className={cn(
              "absolute inset-0 h-full w-full object-cover blur-[3px] brightness-[0.58] saturate-[0.9] transition-opacity duration-300",
              loaded ? "opacity-100" : "opacity-0",
            )}
          />

          {loaded && highlight && (
            <>
              <div
                className="absolute inset-0"
                style={{
                  clipPath: `inset(${highlight.y}% ${100 - highlight.x - highlight.w}% ${
                    100 - highlight.y - highlight.h
                  }% ${highlight.x}%)`,
                }}
              >
                <img
                  src={url}
                  alt=""
                  aria-hidden="true"
                  className="absolute inset-0 h-full w-full object-cover"
                />
              </div>

              <div
                className="pointer-events-none absolute rounded-lg border-2 border-primary ring-4 ring-primary/20"
                style={{
                  left: `${highlight.x}%`,
                  top: `${highlight.y}%`,
                  width: `${highlight.w}%`,
                  height: `${highlight.h}%`,
                }}
              >
                {showLabel && highlight.label && (
                  <span
                    className={cn(
                      "absolute rounded-full bg-primary px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-primary-foreground shadow-sm",
                      highlight.y < 10 ? "left-1 top-1" : "-top-5 left-0",
                    )}
                  >
                    {highlight.label}
                  </span>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
