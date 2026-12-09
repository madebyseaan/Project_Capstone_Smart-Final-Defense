import { cn } from "@/lib/utils";
import { publicAsset } from "@/lib/publicAsset";

export type MascotState =
  | "idle"
  | "waving"
  | "listening"
  | "thinking"
  | "speaking"
  | "answer-found"
  | "cool"
  | "surprised"
  | "sleeping"
  | "typing"
  | "locked"
  | "error"
  | "not-found"
  | "confused"
  | "searching"
  | "love"
  | "thumbs-up"
  | "celebrating";

const MASCOT_FILE: Record<MascotState, string> = {
  idle: "smart-mascot-idle.svg",
  waving: "smart-mascot-waving.svg",
  listening: "smart-mascot-listening.svg",
  thinking: "smart-mascot-thinking.svg",
  speaking: "smart-mascot-speaking.svg",
  "answer-found": "smart-mascot-answer-found.svg",
  cool: "smart-mascot-cool.svg",
  surprised: "smart-mascot-surprised.svg",
  sleeping: "smart-mascot-sleeping.svg",
  typing: "smart-mascot-typing.svg",
  locked: "smart-mascot-locked.svg",
  error: "smart-mascot-error.svg",
  "not-found": "smart-mascot-not-found.svg",
  confused: "smart-mascot-confused.svg",
  searching: "smart-mascot-searching.svg",
  love: "smart-mascot-love.svg",
  "thumbs-up": "smart-mascot-thumbs-up.svg",
  celebrating: "smart-mascot-celebrating.svg",
};

const MASCOT_LABEL: Record<MascotState, string> = {
  idle: "SMART Buddy is ready to help",
  waving: "SMART Buddy is waving hello",
  listening: "SMART Buddy is listening",
  thinking: "SMART Buddy is thinking",
  speaking: "SMART Buddy is answering",
  "answer-found": "SMART Buddy found an answer",
  cool: "SMART Buddy approves",
  surprised: "SMART Buddy is surprised",
  sleeping: "SMART Buddy is resting",
  typing: "SMART Buddy is typing",
  locked: "SMART Buddy says this is locked",
  error: "SMART Buddy hit a snag",
  "not-found": "SMART Buddy could not find it",
  confused: "SMART Buddy is confused",
  searching: "SMART Buddy is searching",
  love: "SMART Buddy loves this",
  "thumbs-up": "SMART Buddy says nice work",
  celebrating: "SMART Buddy is celebrating",
};

interface MascotProps {
  state?: MascotState;
  className?: string;
  /** Accessible label. Pass an empty string when a parent already labels it. */
  label?: string;
}

/**
 * Animated SMART mascot. Each state is a self-contained animated SVG in
 * /public/mascot. Swapping `src` restarts the CSS animation, which makes state
 * changes feel intentional.
 */
export function Mascot({ state = "idle", className, label }: MascotProps) {
  return (
    <img
      src={publicAsset(`mascot/${MASCOT_FILE[state]}`)}
      alt={label ?? MASCOT_LABEL[state]}
      className={cn("select-none", className)}
      draggable={false}
      decoding="async"
    />
  );
}
