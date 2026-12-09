import type { MascotState } from "@/components/assistant/Mascot";
import type { SpotlightArea } from "@/lib/spotlight";

/**
 * SMART Buddy quick tour.
 *
 * Screenshots live in /public/tutorial and are captured at 1440x900. Highlight
 * rectangles are percentages of that image, so they scale with the viewport
 * without any per-device coordinates.
 *
 * The tour is loaded lazily by SmartAssistant. Nothing here is fetched at app
 * startup.
 */

export interface TutorialStep {
  id: string;
  kind?: "tour" | "finish";
  title: string;
  speech: string;
  /** File name in public/tutorial. Omitted on the finish screen. */
  image?: string;
  highlight?: SpotlightArea;
  /** Mascot reaction after the message finishes typing. */
  mood?: MascotState;
}

export const TUTORIAL_STEPS: TutorialStep[] = [
  {
    id: "dashboard",
    title: "Your teacher dashboard",
    speech:
      "Hi! I'm SMART Buddy. This is your dashboard. The left sidebar is your map — Schedule, Class Records, Attendance, My Advisory, and My Archives all live there.",
    image: "01-dashboard.jpg",
    highlight: { x: 0.5, y: 10.5, w: 19, h: 57.5, label: "Sidebar" },
    mood: "waving",
  },
  {
    id: "class-records",
    title: "Encode grades",
    speech:
      "For grades, open Class Records. Pick a subject card, choose the term, then encode Written Work, Performance Task, and Term Assessment scores. I compute and transmute the grades for you.",
    image: "02-class-records.jpg",
    highlight: { x: 21.5, y: 35, w: 76.5, h: 53, label: "Class Records" },
    mood: "cool",
  },
  {
    id: "attendance",
    title: "Take daily attendance",
    speech:
      "If you're an adviser, take attendance here. Mark Present, Absent, Late, or Excused, add a remark, then choose Save & next day. It feeds your SF2 report automatically.",
    image: "03-attendance.jpg",
    highlight: { x: 21.5, y: 41, w: 76.5, h: 58, label: "Daily attendance" },
    mood: "thumbs-up",
  },
  {
    id: "advisory",
    title: "Your advisory home",
    speech:
      "My Advisory is your class home. Use Printables for SF9 and term cards, and Observed Values for the core values ratings. The learner directory is right below.",
    image: "04-advisory.jpg",
    highlight: { x: 21.5, y: 10.5, w: 76.5, h: 43, label: "Advisory tools" },
    mood: "love",
  },
  {
    id: "helper",
    title: "I'm always here",
    speech:
      "And I'm always one tap away. Search the FAQ for grades, locks, forms, sync, or attendance. Every answer is built into SMART — no AI, no waiting, and it still works offline.",
    image: "05-helper.jpg",
    highlight: { x: 66.5, y: 21.5, w: 31.5, h: 76, label: "SMART Buddy" },
    mood: "waving",
  },
  {
    id: "finish",
    kind: "finish",
    title: "You're all set!",
    speech:
      "That's the quick tour. I'll be right here in the corner whenever you need a fast answer. Happy teaching!",
    mood: "celebrating",
  },
];
