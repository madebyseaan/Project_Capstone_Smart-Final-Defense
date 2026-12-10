# FIX-03c — "Term not yet active" banner

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-10 by the orchestrator session |
| Base | `3d11eb5` (or current `main` HEAD) |
| Owner | workhorse session |
| Checker | orchestrator session |
| Scope | **frontend only** — no server change |

> The server already blocks writes (FIX-03b) and returns the term context (FIX-03a). This fix makes
> the lock visible before a teacher types anything.

## 0. Priority order

1. **ANTI-REGRESSION** — no change to any existing page behavior, fetch, or term display.
2. **Playwright** — new read-only spec for the banner (UPCOMING + ENDED). Required.
3. **Gates** — typecheck, root build, lint.
4. **PM2** — client log check; no server restart needed.
5. **NO GUESSING** — cite the existing response fields; no new API call, no invented state.

## 1. Objective

Show a clear, non-blocking banner when EnrollPro reports that no term is active, using the fields
already returned by `GET /api/grades/dashboard` (`termState`, `upcomingTerm`) and
`GET /api/admin/settings` (`settings.termState`, `settings.upcomingTerm`).

## 2. Acceptance criteria

1. New `TermStateBanner` renders **nothing** when `termState` is `ACTIVE` or missing.
2. `UPCOMING` → "Term not yet active" + `{displayLabel} starts {startDate}` + "Grades and
   attendance are locked until then."
3. `BETWEEN_TERMS` → "No term is active" + upcoming dates + "Term-scoped writes are locked."
4. `ENDED` → "School year ended" + "Term-scoped writes are locked. Published grades stay readable."
5. `UNSCHEDULED` / `UNKNOWN` → "Term schedule unavailable" + "Term-scoped writes are locked until
   EnrollPro can be verified."
6. Teacher dashboard shows the banner when the state is not ACTIVE.
7. Admin Academic section shows the same state at the top (compact variant).
8. No new network request; only the fields already in the payload.
9. `data-testid="term-state-banner"` for Playwright.

## 3. Non-goals

- Do not disable inputs or buttons client-side; the server is the write authority.
- Do not change the admin `currentTerm` dropdown or any save path.
- Do not add a banner to the class-record page (it lacks the context fields; the 423 toast explains
  the block there).
- No server, API, or schema change.

## 4. Allowed files

| File | Change |
|---|---|
| `src/components/layout/TermStateBanner.tsx` | **new** |
| `src/pages/teacher/Dashboard.tsx` | add fields to the local data type + render the banner |
| `src/pages/admin/components/AcademicSection.tsx` | render the compact banner |
| `e2e/term-state-banner.spec.ts` | **new**, read-only |
| `docs/regression/2026-12-09/fix-03c/*` | evidence |

Any other file = **STOP**.

## 5. Invariants

1. ACTIVE or missing state renders `null` — no layout shift for the normal case.
2. Use semantic tokens only (`border-border`, `bg-muted/50`, `text-foreground`,
   `text-muted-foreground`). No `text-gray-*`, no inline color styles.
3. The banner is informational; it never blocks a click.
4. The dashboard's existing `currentTerm` label and term selector are unchanged.
5. No new API call, no polling, no local clock.
6. The banner must not render on any page that does not receive the context.

## 6. Steps

### 6.1 Component

`src/components/layout/TermStateBanner.tsx`:

```tsx
interface TermStateBannerProps {
  termState?: TermState | null;
  upcomingTerm?: TermWindow | null;
  compact?: boolean;
}
```

- Return `null` for `ACTIVE`/undefined.
- Title + description per §2; include the date exactly as `startDate` (YYYY-MM-DD).
- `role="status"`, `data-testid="term-state-banner"`.
- `compact` reduces padding/typography for the admin section.

### 6.2 Teacher dashboard

- Add `termState?: TermState; upcomingTerm?: TermWindow | null;` to `DashboardData` (it already has
  `currentTerm`).
- Render `<TermStateBanner termState={data.termState} upcomingTerm={data.upcomingTerm} />` below
  the page header, above the stats.
- Import `TermState`/`TermWindow` from `@/lib/api`.

### 6.3 Admin Academic section

- `settings` already carries `termState` and `upcomingTerm` (FIX-03a).
- Render the compact banner at the top of the section.

### 6.4 Playwright (read-only)

`e2e/term-state-banner.spec.ts`:

1. Login as teacher.
2. `page.route("**/api/grades/dashboard", ...)`: `route.fetch()`, parse JSON, set
   `termState: "UPCOMING"`, `upcomingTerm: { identity: "T1", displayLabel: "TERM 1", order: 1,
   startDate: "2026-06-03", endDate: "2026-09-06" }`, fulfill.
3. Reload the dashboard; assert the banner is visible with "Term not yet active" and "2026-06-03".
4. Second test: `termState: "ENDED"`, `upcomingTerm: null`; assert "School year ended".
5. No writes; collect console/API problems with the existing `collectProblems` fixture; assert none.

Do not mutate the database.

## 7. Gates

```powershell
pnpm run typecheck
pnpm run build
pnpm run lint
pnpm exec playwright test e2e/term-state-banner.spec.ts
```

Pass: typecheck 0, build 0, lint 0 errors, Playwright 2 passed / 0 failed.

- Full server suite: **N/A** — no server file changes. State the reason.
- PM2: no restart required; check `pm2 logs client --lines 100 --nostream` for compile errors and
  `GET /api/health` = 200.

## 8. Evidence

`docs/regression/2026-12-09/fix-03c/`: `playwright.txt`, `build.txt`, `pm2-client.log`, `notes.md`.

## 9. Rollback

`git revert <head_sha>` — additive UI only.

## 10. Output to paste back

```
FIX-03c REPORT
base_sha:
head_sha:
files_changed:
allowed_files_only: yes/no
banner states covered: UPCOMING / ENDED / (others?)
playwright: passed / failed / skipped
typecheck / build / lint:
server suite: N/A reason
pm2 client: compile errors / health
unknowns:
notes:
```

## 11. Stop conditions

- A new API request is added.
- ACTIVE renders a banner.
- A banned color class or inline style is used.
- A page without context fields renders the banner.
- Playwright fails or skips the banner assertions.
