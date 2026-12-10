# FIX-03c — "Term not yet active" banner notes

Date: 2026-12-10 (session), executed 2026-12-10 11:33–11:44 +08:00
Base: `abcaa57` (FIX-03c guardrail on top of `3d11eb5`)

## What landed

- `src/components/layout/TermStateBanner.tsx` — **new** informational banner.
- `src/pages/teacher/Dashboard.tsx` — `termState` / `upcomingTerm` added to the
  local `DashboardData` type; banner rendered below the hero, above the stats,
  and at the top of the mobile dashboard.
- `src/pages/admin/components/AcademicSection.tsx` — compact banner at the top
  of the Academic section.
- `e2e/term-state-banner.spec.ts` — **new**, read-only, 2 tests.

Frontend only. No server, API, schema, or fetch change. The banner reads the
fields already returned by FIX-03a (`termState`, `upcomingTerm` on the teacher
dashboard payload and inside `settings` on `GET /admin/settings`).

## Banner matrix

| termState | Title | Description |
|---|---|---|
| `ACTIVE` / missing | *(renders nothing)* | — |
| `UPCOMING` | Term not yet active | `TERM 1 starts 2026-06-03. Grades and attendance are locked until then.` |
| `BETWEEN_TERMS` | No term is active | `{upcoming} starts {date}. Term-scoped writes are locked.` |
| `ENDED` | School year ended | `Term-scoped writes are locked. Published grades stay readable.` |
| `UNSCHEDULED` / `UNKNOWN` | Term schedule unavailable | `Term-scoped writes are locked until EnrollPro can be verified.` |

- `role="status"` + `data-testid="term-state-banner"` on every rendered state.
- `compact` reduces padding and description typography (admin section).
- Semantic tokens only: `border-border`, `bg-muted/50`, `text-foreground`,
  `text-muted-foreground`. No raw palette, no inline colors.
- Informational only: no input/button is disabled and no click is blocked.

## Placement (no layout shift when ACTIVE)

- Teacher desktop: inside the existing `space-y-6` column, between the hero and
  the stats cards.
- Teacher mobile: before `MobileDashboard`; the wrapper only exists when the
  state is non-ACTIVE, so the normal case is unchanged.
- Admin: top of `AcademicSection` with a conditional `mb-5` wrapper, so an
  ACTIVE/missing state adds no empty margin.

## Playwright

`pnpm exec playwright test e2e/term-state-banner.spec.ts` → **2 passed / 0 failed**
(`playwright.txt`). Both tests intercept `**/api/grades/dashboard`, override
`termState`/`upcomingTerm`, reload `/teacher`, and assert the banner copy plus
zero console/API problems. No writes.

Admin coverage (acceptance 7) was verified with a temporary ignored spec that
intercepted `**/api/admin/settings`, opened `/admin/settings` → Academic, and
asserted the compact banner and "2026-06-03". Result: **1 passed**
(`admin-check.txt`); the temporary spec was removed after the run.

## Gates

- `pnpm run typecheck` → 0
- `pnpm run build` → 0 (`build.txt`)
- `pnpm run lint` → 0 errors, 1413 warnings (unchanged baseline; `lint.txt`)
- Full server suite: **N/A** — no server file changed.
- PM2: **no restart** (frontend only; Vite HMR picked up the change).
  `GET /api/health` → 200. `pm2 logs client --lines 100 --nostream`
  (`pm2-client.log`) shows no compile errors; the only errors are stale
  `ECONNREFUSED` proxy lines from 20:58, when the backend was down earlier.

## Unknowns

None. The banner never invents a state: it maps only the five known term states
and falls back to "Term schedule unavailable" for any future value.
