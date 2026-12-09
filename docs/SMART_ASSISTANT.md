# SMART Buddy — built-in FAQ, visual examples, and quick tour

SMART Buddy is the in-app help assistant for the teacher portal. It is **FAQ only — no AI, no chat, no API key**.

- Every answer is bundled in the client (`src/lib/assistantFaq.ts`), so it works offline and inside the PWA.
- Nothing the teacher types is sent to an AI service. The search only filters the built-in answers.
- Each expanded answer shows a **screenshot with a spotlight** on the exact control being explained.
- A **quick tour** overlays the current page with a translucent, blurred background and types its explanation beside a large floating mascot.
- All mascots use the updated transparent SVGs — no background circle.

## Where it appears

- Floating mascot button, bottom-right of the teacher portal (above the mobile bottom nav).
- First click opens the quick tour. Later clicks open the FAQ panel.
- The panel stays in the right rail. Clicking a question expands the answer inline with the screenshot, mascot reaction, and text.
- The page behind the panel remains visible under a blurred veil.
- The tour can be replayed from the large **Take the 60-second tour** banner.

## Visual FAQ examples

Every FAQ entry has an `example` in `EXAMPLE_BY_ID` (`src/lib/assistantFaq.ts`):

```ts
{
  image: "tutorial/02-class-records.jpg",
  alt: "Class Records page with subject cards",
  highlight: { x: 21.5, y: 35, w: 76.5, h: 53, label: "Open a class" },
  caption: "Pick your subject card on the Class Records page.",
}
```

Expanding a question shows the screenshot first, with everything blurred/dimmed except the percentage-based spotlight, followed by the written answer and shortcut. The panel auto-scrolls the answered question into view.

Images live in `public/tutorial/`:

| Image | Used for |
|---|---|
| `01-dashboard.jpg` | sidebar, advisory visibility, integrated systems |
| `02-class-records.jpg` | choosing a class, refreshing class lists |
| `03-attendance.jpg` | daily attendance, date fixes, monthly stats |
| `04-advisory.jpg` | advisory overview, Printables, Observed Values |
| `05-helper.jpg` | SMART Buddy panel and tour CTA |
| `06-class-record.jpg` | weights, term selector, ledger, Excel, AIMS, clear scores |
| `07-class-record-locked.jpg` | lock banner and Request Access |
| `09-login.jpg` | teacher login and session help |
| `10-school-forms.jpg` | SF1/SF2/SF5/SF6, school-year filter, printing |
| `11-student-forms.jpg` | SF9 and SF10 |
| `12-offline.jpg` | offline banner and local-data behavior |

All screenshots use the **default SMART system color (emerald)**, not a school's branding colors, so the examples stay consistent across deployments.

## Quick tour

| Piece | File |
|---|---|
| Tour steps / highlight coordinates | `src/lib/assistantTutorial.ts` |
| Tour player | `src/components/assistant/AssistantTutorial.tsx` |
| Screenshots (1440×900 JPEG) | `public/tutorial/01-dashboard.jpg` … `05-helper.jpg` |

Each step:

1. Shows a screenshot of the teacher portal.
2. Blurs and dims everything except a percentage-based spotlight.
3. Shows a large animated mascot that types the explanation beside the screenshot.
4. Switches to a reaction state (`cool`, `thumbs-up`, `love`, `waving`, `celebrating`) when the text finishes.

The tour is a full-screen modal with a **transparent content layer** and a `bg-background/30 + backdrop-blur-sm` veil. The page where the teacher clicked stays visible behind the tour instead of being replaced by a white screen.

Replaying the tour: open the panel and choose **Take the 60-second tour**.

> The bundled screenshots use fictional demo data (SMART Demo National High School). Replace them with your own 1440×900 captures if you want the tour to show real school branding and learners.

### Updating the tour

- Replace a screenshot with another 1440×900 JPEG and keep the same file name.
- Adjust `highlight` in `assistantTutorial.ts` with percentages (`x`, `y`, `w`, `h`).
- Text is typed automatically; keep each `speech` to two or three short sentences.
- The finish step has no screenshot; it uses the celebrating mascot.

## Mascot states

The 18 transparent SVGs live in `public/mascot/` and are mapped in `src/components/assistant/Mascot.tsx`. The launcher, panel header, and tour mascot render them without a background box; a soft radial glow and drop shadow make them float.

| Context | State |
|---|---|
| Launcher idle | `idle`, then `sleeping` after 60 seconds |
| Panel opens | `waving` |
| Search focused | `listening` |
| Search has matches | `searching` |
| Search has no matches | `confused`, then `not-found` |
| FAQ answer opened | `answer-found` (or `locked` / `thinking` for matching topics) |
| Category selected | `cool` |
| Quick tour talking | `speaking`, then the step mood |
| Quick tour finish | `celebrating` |
| Screenshot failed to load | `error`, plus a typed fallback message |

## Files

| File | Purpose |
|---|---|
| `src/components/assistant/SmartAssistant.tsx` | Floating launcher, right-rail panel, tour lifecycle, idle/sleep behavior |
| `src/components/assistant/AssistantFaqView.tsx` | Search, categories, inline answer expansion, screenshot examples |
| `src/components/assistant/AssistantTutorial.tsx` | Transparent tour overlay, typewriter, progress |
| `src/components/assistant/SpotlightImage.tsx` | Shared blur + spotlight screenshot renderer |
| `src/components/assistant/Mascot.tsx` | Mascot state → SVG mapping |
| `src/lib/assistantFaq.ts` | FAQ content, search, and per-answer examples |
| `src/lib/assistantTutorial.ts` | Tour copy and spotlight coordinates |
| `src/lib/spotlight.ts` | Shared spotlight rectangle type |
| `src/lib/publicAsset.ts` | Base-aware `/public` URL helper |
| `src/layouts/TeacherLayout.tsx` | Mounts the widget for the teacher portal |

## Updating answers

Edit `src/lib/assistantFaq.ts`.

- `question` is the accordion title.
- `answer` is an array of short paragraphs.
- `keywords` power search — include the words teachers actually use ("submit", "locked", "SF9", "offline").
- `example` is the screenshot + spotlight + caption shown above the answer text.
- `link` is optional and adds an in-app shortcut.

Keep answers short, action-oriented, and aligned with what SMART actually does. If a UI label or route changes, update the matching answer, example highlight, and `link.href`.

## Performance and privacy

- **No network calls.** Search and answers are local. Nothing is sent to an AI provider or stored in SMART's database.
- **No database writes.** The widget does not add tables, jobs, or API routes.
- **Lazy tour.** `AssistantTutorial.tsx` is a separate Vite chunk (about 4 KB gzip). It loads only when the tour starts.
- **On-demand images.** The 11 JPEGs total about 1.2 MB and load only when the matching question is selected or the tour step is visited. They are not part of the PWA's initial precache (the Workbox glob includes SVG/JS/CSS/HTML/PNG, not JPEG).
- **Offline behavior.** The FAQ text always works. If an example/tour screenshot has not been cached yet, the card shows the `error` mascot with the written explanation instead of a broken image.
- **No polling.** The only idle timer is one 60-second `setTimeout` that puts the launcher mascot to sleep; it is cleared when the panel opens.
- **Small footprint.** The FAQ content is a few KB of static data; the transparent mascot SVGs are cached with the rest of the app.

## Verification

```bash
pnpm run typecheck
pnpm run build
pnpm run lint
```
