# PM2 Process Setup - Build Handoff for MRF

**Status:** Implemented and verified in SMART and in SORT (MRF) on 2026-11-28.
**Audience:** MRF engineering team and/or MRF's AI coding agent.
**Purpose:** Reproduce SMART's PM2 dev-stack setup so MRF and SMART can run side by side on one machine without fighting over process names or ports.
**Verified stack:** PM2 `7.0.3`, Node `v24.13.1`, Windows 11 (win32).

This document is self-contained. Every code block is the actual code shipped in SMART and/or SORT, not a sketch. Adapt only the parts marked **ADAPT** (app names, ports, script paths). Keep the guardrails identical.

---

## 0. How to run this handoff

Paste this file to the MRF agent with this instruction:

> Implement the attached PM2 handoff in the MRF codebase. Use MRF's own app names, ports, and script paths as given in Section 4. Do not rename or restart SMART's existing `server` / `client` PM2 apps. Follow the implementation order in Section 4, then run the checklist in Section 7 and report PASS/FAIL with `file:line` evidence.

Rules for MRF:

1. **Never reuse the app names `server` or `client`.** PM2 app names are unique per daemon on a machine. Reusing them clobbers SMART's running processes. Use a prefix (`sort-server`, `sort-client`).
2. **Never reuse SMART's ports.** SMART owns backend `5003` and frontend `5173`. MRF gets `5000` and `5174`.
3. **`watch: false` on every app.** PM2's file watcher duplicates what `ts-node-dev --respawn` and Vite already do, and causes restart storms.
4. **Scope every mutating command to MRF's app names.** `pm2 restart all` in a shared daemon restarts SMART too.
5. **Commit `ecosystem.config.cjs`.** It is source, not a local artifact. Secrets do not belong in it.

---

## 1. What this setup does and does not do

### Does

- Runs the MRF backend and frontend in the background, surviving terminal close and editor restart.
- Survives a backend crash via `autorestart: true` with a `max_restarts` cap.
- Starts the frontend only after `/api/health` answers, so Vite never boots against a dead API.
- Keeps SMART and MRF in one PM2 daemon, visible in one `pm2 list`.
- Gives one command per lifecycle action (`pm2:start`, `pm2:stop`, `pm2:restart`, `pm2:logs`).

### Does not

- Does not install itself. `npm install -g pm2` is a one-time machine step, per Section 4.1.
- Does not build the frontend. It runs `vite` in dev mode, same as `npm run dev`. A production build is a deployment concern, not this setup.
- Does not run Prisma migrations, seeding, or `prisma generate`. Run those manually.
- Does not start on boot on Windows. See Section 8.4.
- Does not fix port conflicts. It only makes them fail loudly (Section 4.3).

### Honest limitations

- PM2 is a **development convenience** here, not a deployment target. SMART's README states this explicitly. Do not model production on it.
- On Windows, `pm2 startup` is unsupported. There is no true boot autostart without Task Scheduler or `pm2-installer`.
- In a shared daemon, one `pm2 kill` takes down both projects. Same for `pm2 restart all`.
- Logs are unbounded by default. `pm2-logrotate` is optional (Section 8.5).

---

## 2. Prerequisites

| Requirement | Why |
|---|---|
| PM2 installed globally | `npm install -g pm2`. Not a project dependency. |
| Node and npm on `PATH` for the PM2 daemon | PM2 resolves `node` from the daemon's environment, not your shell. |
| A `/api/health` endpoint returning `200` | The client wrapper polls it. MRF's `server/src/index.ts:29` already has one. |
| Backend and frontend runnable separately | PM2 starts them as distinct processes, not via `concurrently`. |
| Free ports | Check with `Get-NetTCPConnection -LocalPort <port> -State Listen` before assigning. |

Port allocation on the shared machine:

| Project | Backend | Frontend | PM2 app names |
|---|---|---|---|
| SMART | `5003` | `5173` | `server`, `client` |
| SORT / MRF | `5000` | `5174` | `sort-server`, `sort-client` |

**ADAPT:** if MRF already runs on different ports, keep MRF's existing ports. What must not happen is MRF and SMART sharing a port, or MRF's frontend port being missing from the backend's CORS allowlist.

---

## 3. Architecture

| Piece | Responsibility | File |
|---|---|---|
| Process list | Declares every app, its cwd, entry script, restart policy, env | `ecosystem.config.cjs` |
| Client gate | Polls `/api/health`, then spawns Vite | `scripts/wait-for-server.cjs` |
| Lifecycle wrappers | `pm2:start`, `pm2:stop`, `pm2:restart`, `pm2:logs`, `pm2:list` | `package.json` scripts |
| Ready signal (optional) | Lets `wait_ready: true` resolve immediately instead of timing out | `server/src/index.ts` |

### Why the client is a wrapper, not `vite`

The obvious config is `script: 'vite'` with `args: '--port 5174'`. It does not work well:

- PM2's `script` resolution for `node_modules/.bin` shims is unreliable on Windows.
- Even when it starts, Vite boots in parallel with the backend. The first page load hits a dead API, React Query retries, and you get console noise on every start.

`scripts/wait-for-server.cjs` fixes both: it is a plain Node file (no shim resolution), it polls health first, then `spawn`s Vite with `stdio: 'inherit'` so Vite's output still reaches `pm2 logs`. When Vite exits, the wrapper exits with the same code, so PM2's restart policy still applies.

### Request flow

1. `pm2 start ecosystem.config.cjs` reads the app list.
2. PM2 launches `sort-server` in `./server` via `ts-node-dev`.
3. PM2 launches `sort-client`, which is the health-polling wrapper.
4. The wrapper polls `http://localhost:5000/api/health` once per second, up to 60 times.
5. On the first `200`, it spawns Vite on `:5174` with `--strictPort`.
6. Both apps report `online` in `pm2 list`.
7. If the backend crashes, PM2 restarts it up to `max_restarts: 10`. The frontend keeps running (Vite survives a transient API outage).

---

## 4. Implementation, in order

### 4.1 Install PM2 globally

```bash
npm install -g pm2
pm2 --version   # expect 7.x
```

Do not add `pm2` to `package.json`. It is a machine tool, not a project dependency, and adding it causes lockfile churn for no benefit.

### 4.2 Check the ports before writing config

```powershell
foreach ($p in 5000,5173,5174) {
  $t = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue
  if ($t) { "port $p : IN USE by PID $($t.OwningProcess)" } else { "port $p : free" }
}
```

**ADAPT:** substitute MRF's intended ports. If a port is held by SMART, pick another and add it to MRF's CORS allowlist.

### 4.3 Confirm the health endpoint and CORS allowlist

MRF's `server/src/index.ts:29` already exposes:

```ts
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});
```

And `server/src/index.ts:17-20` already allows the frontend port:

```ts
app.use(cors({
  origin: ["http://localhost:5173", "http://localhost:5174", "http://localhost:5175", "http://localhost:3000"],
  credentials: true,
}));
```

**ADAPT:** if the frontend port is not in `origin`, add it. A CORS rejection looks like a dead backend and wastes an hour.

If MRF has no health route, add one. It must be unauthenticated and cheap.

### 4.4 Create `ecosystem.config.cjs`

```js
// PM2 process list for SORT - MRF.
// Start:  npm run pm2:start
// Names are prefixed `sort-` so this can share one PM2 daemon with SMART
// (which owns the bare `server` / `client` names).
module.exports = {
  apps: [
    {
      name: 'sort-server',
      cwd: './server',
      script: './node_modules/ts-node-dev/lib/bin.js',
      args: '--respawn --transpile-only src/index.ts',
      wait_ready: true,
      listen_timeout: 15000,
      autorestart: true,
      max_restarts: 10,
      watch: false,
      env: {
        PORT: '5000',
      },
    },
    {
      name: 'sort-client',
      cwd: '.',
      script: './scripts/wait-for-server.cjs',
      autorestart: true,
      watch: false,
    },
  ],
};
```

Field by field:

| Field | Why |
|---|---|
| `name` | Must be unique in the daemon. Prefix it. |
| `cwd` | Each app runs from its own directory; scripts resolve relative to it. |
| `script: ts-node-dev/lib/bin.js` | Bypasses the `.cmd` shim on Windows. Do not use `script: 'ts-node-dev'`. |
| `args: --respawn --transpile-only` | Same flags as `server/package.json`'s `dev` script. `--respawn` keeps watching in-process. |
| `wait_ready: true` | PM2 waits for a `ready` message instead of assuming the process is up. Only useful with 4.6. |
| `listen_timeout: 15000` | Fallback if no `ready` arrives. Prevents an eternal hang. |
| `max_restarts: 10` | Caps crash loops so a broken module does not spin the CPU. |
| `watch: false` | Non-negotiable. ts-node-dev already watches. |
| `env` | Only non-secret, non-project config. Everything else belongs in `server/.env`. |

**ADAPT:** the script path works for `ts-node-dev`. If MRF compiles to `dist/` instead:

```js
script: 'dist/index.js',
```

and drop `wait_ready` unless you add the ready signal from 4.6. For a pnpm workspace, `./node_modules/ts-node-dev/lib/bin.js` may be hoisted to the workspace root — point at the real resolved path, or use the `dist` variant.

**Note on `NODE_ENV`:** SMART's config sets `NODE_ENV: 'production'` at `ecosystem.config.cjs:14` so Express never leaks stack traces in responses. SORT deliberately does **not**, because its server runs in dev mode and production semantics change framework behavior. Decide per project; do not copy blindly.

### 4.5 Create `scripts/wait-for-server.cjs`

```js
// Holds the Vite client until the backend answers /api/health,
// so the frontend never boots against a dead API under PM2.
const http = require("http");
const { spawn } = require("child_process");

const SERVER_URL = "http://localhost:5000/api/health";
const MAX_RETRIES = 60;
const RETRY_INTERVAL = 1000;

// SMART's Vite already owns 5173, so SORT pins its own port.
// 5174 is already in the backend CORS allowlist (server/src/index.ts).
const VITE_ARGS = ["node_modules/vite/bin/vite.js", "--host", "--port", "5174", "--strictPort"];

function checkServer() {
  return new Promise((resolve) => {
    http
      .get(SERVER_URL, (res) => {
        resolve(res.statusCode === 200);
      })
      .on("error", () => resolve(false));
  });
}

async function main() {
  console.log("[wait-for-server] Waiting for backend to be ready...");

  for (let i = 0; i < MAX_RETRIES; i++) {
    if (await checkServer()) {
      console.log("[wait-for-server] Backend is ready. Starting client...");
      const child = spawn("node", VITE_ARGS, {
        stdio: "inherit",
        cwd: __dirname + "/..",
      });
      child.on("exit", (code) => process.exit(code ?? 0));
      return;
    }
    await new Promise((r) => setTimeout(r, RETRY_INTERVAL));
  }

  console.error("[wait-for-server] Backend did not start in time. Starting client anyway...");
  const child = spawn("node", VITE_ARGS, {
    stdio: "inherit",
    cwd: __dirname + "/..",
  });
  child.on("exit", (code) => process.exit(code ?? 0));
}

main();
```

Behavior worth preserving:

- **Timeout starts the client anyway.** A hard failure means you cannot load the UI to see *why* the backend is down. Degrade, do not block.
- **`--strictPort`.** Without it, Vite silently drifts to the next free port when 5174 is taken, and then CORS fails with a confusing error. Fail loudly instead.
- **Exit-code propagation.** PM2 needs the wrapper to exit when Vite dies, or it thinks the app is healthy.
- **`stdio: 'inherit'`.** Keeps Vite output in `pm2 logs sort-client`.

**ADAPT:** `SERVER_URL` port, `VITE_ARGS` port. Both must match Section 4.3 and Section 4.4.

### 4.6 Optional: send the PM2 ready signal

SMART's backend signals readiness explicitly at `server/src/index.ts:252-255`:

```ts
// Signal PM2 the server is listening (health endpoint is ready now)
if (typeof process.send === "function") {
  process.send("ready");
}
```

Add this inside the `app.listen` callback, **after** the port is bound. It makes `wait_ready: true` resolve immediately instead of falling through `listen_timeout` after 15 seconds.

MRF's `server/src/index.ts:34-36` does not have it today, so `wait_ready` currently just times out after 15s and proceeds. Not a failure — only slower starts and a spurious PM2 warning.

**ADAPT:** if MRF's `listen` callback performs awaited startup work (seeding, cache warmup, sync), decide whether `ready` should fire before or after it. SMART fires it early, before the awaits at `index.ts:257-262`, accepting that health answers before seeding finishes. Firing after is stricter but risks the timeout on a slow first boot.

### 4.7 Wire the npm scripts

MRF's `package.json:6-11` becomes:

```json
"scripts": {
  "dev": "vite",
  "build": "tsc -b && vite build",
  "lint": "eslint .",
  "preview": "vite preview",
  "pm2:start": "pm2 start ecosystem.config.cjs",
  "pm2:stop": "pm2 stop sort-server sort-client",
  "pm2:restart": "pm2 restart sort-server sort-client",
  "pm2:logs": "pm2 logs",
  "pm2:list": "pm2 list"
}
```

For comparison, SMART's `package.json:10-14` uses bare `all`:

```json
"pm2:start": "pm2 start ecosystem.config.cjs",
"pm2:stop": "pm2 stop all",
"pm2:restart": "pm2 restart all",
"pm2:logs": "pm2 logs",
"pm2:list": "pm2 list"
```

**ADAPT:** MRF must scope `stop` and `restart` to its own app names. `all` is only safe when the project owns the entire daemon. This is the single most important difference between SMART's scripts and MRF's.

### 4.8 Do not add the config to `.gitignore`

`ecosystem.config.cjs` is committed in SMART and should be committed in MRF. `.gitignore` already covers the right things — `logs`, `*.log`, `dist`, `node_modules`.

Do **not** put real secrets in `env`. MRF's `server/.env` stays the source of truth and stays ignored.

### 4.9 Start and verify

```bash
npm run pm2:start
```

Expected output: PM2 warns `App sort-server has option 'wait_ready' set`, launches both, and prints a table with both apps `online`. If SMART is also running, the table shows four apps and none of the PIDs changed for SMART.

---

## 5. Daily operations

| Task | Command |
|---|---|
| Start MRF | `npm run pm2:start` (idempotent; does not disturb already-running apps) |
| Stop MRF | `npm run pm2:stop` |
| Restart MRF | `npm run pm2:restart` |
| Apply a config change | `pm2 restart sort-server --update-env` |
| Tail all logs | `npm run pm2:logs` |
| Tail one app | `npx pm2 logs sort-server` |
| Logs without tailing (for evidence) | `npx pm2 logs sort-server --lines 100 --nostream` |
| Status of everything | `pm2 list` / `pm2 status` |
| Remove MRF apps | `pm2 delete sort-server sort-client` |
| Persist the current list | `pm2 save` |
| Restore a persisted list | `pm2 resurrect` |

Restarting only the backend after a server-side change:

```bash
npx pm2 restart sort-server --update-env
```

`--update-env` matters when anything in `ecosystem.config.cjs`'s `env` block changed. Without it, PM2 keeps the old environment.

---

## 6. Hard requirements

These are the rules that prevent the shared-daemon failure modes. They are not preferences.

1. **App names are globally unique per daemon.** Two projects cannot both define `server`. Prefix by project.
2. **`watch: false` on every app.** PM2's watcher plus `ts-node-dev --respawn` equals two watchers and restart storms.
3. **No secret values in `ecosystem.config.cjs`.** It is committed. Use `server/.env`.
4. **Every mutating PM2 command names its apps.** `restart all`, `delete all`, `stop all`, and `kill` cross project boundaries.
5. **`max_restarts` is set.** An unset or infinite value turns one bad import into a CPU spike.
6. **The client wrapper must exit when Vite exits.** Otherwise PM2 reports a dead frontend as `online`.
7. **`--strictPort` on Vite.** Silent port drift is a CORS bug in disguise.

---

## 7. Verification checklist

Run all of these after `npm run pm2:start`. Report PASS/FAIL with evidence.

### Process state

```powershell
pm2 list
```

- [ ] `sort-server` present, status `online`.
- [ ] `sort-client` present, status `online`.
- [ ] `↺` (restart count) stable, not climbing.
- [ ] If SMART is running, its `server` / `client` PIDs are unchanged.

### Endpoints

```powershell
(Invoke-WebRequest -Uri 'http://localhost:5000/api/health' -UseBasicParsing).Content
(Invoke-WebRequest -Uri 'http://localhost:5174' -UseBasicParsing).StatusCode
```

- [ ] Health returns `{"status":"ok",...}` with HTTP `200`.
- [ ] Frontend returns `200`.
- [ ] SMART's `http://localhost:5003/api/health` and `:5173` still return `200`.

### Logs

```powershell
npx pm2 logs sort-server --lines 20 --nostream
npx pm2 logs sort-client --lines 20 --nostream
```

- [ ] Server log shows `Server running on http://localhost:5000`.
- [ ] Server **error** log is empty.
- [ ] Client log shows `[wait-for-server] Backend is ready. Starting client...` then Vite's `Local: http://localhost:5174`.
- [ ] Client log contains no `EADDRINUSE`.

### Restart isolation

```powershell
npx pm2 restart sort-server
pm2 list
```

- [ ] Only `sort-server`'s `↺` incremented.
- [ ] SMART's apps show unchanged uptime.
- [ ] Health returns `200` within a few seconds.

### Crash recovery

Kill the backend PID from `pm2 list`, then:

```powershell
Start-Sleep -Seconds 5; pm2 list
```

- [ ] `sort-server` is back to `online` without manual action.
- [ ] `↺` incremented by one.

### Idempotency

```powershell
npm run pm2:start
```

- [ ] Output says the apps are already running; no duplicate entries appear in `pm2 list`.

---

## 8. Gotchas

### 8.1 `wait_ready` without a ready signal

`wait_ready: true` with no `process.send("ready")` does not fail — PM2 waits `listen_timeout` (15s), then proceeds. If you see `[PM2][WARN] App ... has option 'wait_ready' set, waiting for app to be ready...` followed by a delayed start, that is why. Either add the signal (Section 4.6) or drop the option.

### 8.2 `script: 'ts-node-dev'` fails on Windows

PM2 cannot reliably resolve the `.cmd` shim. Use the real JS entry:

```js
script: './node_modules/ts-node-dev/lib/bin.js',
args: '--respawn --transpile-only src/index.ts',
```

Same reasoning for `vite`: this is why Vite is spawned from the wrapper rather than declared as a PM2 `script`.

### 8.3 `pm2 restart all` is a shared-daemon footgun

In a daemon holding both projects, `restart all` restarts SMART. `delete all` removes both projects from the process list. Always scope by name.

### 8.4 No boot autostart on Windows

`pm2 startup` is not supported on Windows — it exits with a message pointing at `pm2-installer`. Options, in order of least hassle:

1. **Accept manual start.** `npm run pm2:start` is idempotent and takes a second. Simplest.
2. **`pm2 save` + `pm2 resurrect`.** Persists the list across daemon restarts within a session, not across reboots by itself.
3. **Task Scheduler.** Create a "At log on" task running `pm2 resurrect`. This is the working Windows equivalent.
4. **`pm2-installer`.** A community package that wires PM2 to Windows services. Heavier; adds a service dependency to troubleshoot.

### 8.5 Log growth

PM2 does not rotate logs. On a long-running dev machine they grow without bound.

```bash
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 7
```

If the module misbehaves on Windows, delete logs manually:

```powershell
Remove-Item "$env:USERPROFILE\.pm2\logs\*" -Force
```

### 8.6 Port already in use

`EADDRINUSE` in `sort-server` logs means the port is taken — usually by a non-PM2 `npm run dev` in another terminal. Find and kill it:

```powershell
$t = Get-NetTCPConnection -LocalPort 5000 -State Listen
Stop-Process -Id $t.OwningProcess
npx pm2 restart sort-server
```

### 8.7 Config changes need `--update-env`

Editing `env` in `ecosystem.config.cjs` and running plain `pm2 restart` keeps the old environment. Use `--update-env`.

### 8.8 `.env` is not loaded by the `env` block

`ecosystem.config.cjs`'s `env` only sets what you write there. MRF's server loads `server/.env` itself via `dotenv.config()` at `server/src/index.ts:5`. Do not duplicate `.env` values into the config — you will create two sources of truth that drift.

### 8.9 Prisma is not started by PM2

Neither `prisma generate` nor `db push` runs on PM2 start. MRF's `server/package.json` has `predev` and `postinstall` hooks that handle generate, but they do not fire under PM2 because PM2 invokes `ts-node-dev` directly, bypassing npm scripts. If a schema changed, run:

```bash
cd server
npm run prisma:generate
```

manually before restarting. Otherwise you get a client/schema mismatch at runtime.

---

## 9. Rollback

PM2 setup is fully reversible and touches nothing outside the repo.

```bash
# Stop and remove MRF from the daemon (SMART unaffected)
pm2 delete sort-server sort-client

# Remove the files
rm ecosystem.config.cjs
rm scripts/wait-for-server.cjs

# Revert the package.json scripts
git checkout -- package.json
```

If a `ready` signal was added to `server/src/index.ts`, revert that hunk too. It is inert outside PM2 (`typeof process.send === "function"` is false under plain `node`), so it can be left in place safely.

After rollback, `npm run dev` remains the normal workflow. Nothing that PM2 added is required by the build, the tests, or the app.

---

## 10. Adapting to a different stack

### 10.1 MRF does not use `ts-node-dev`

Compile first, then run `dist`:

```js
{
  name: 'sort-server',
  cwd: './server',
  script: 'dist/index.js',
  autorestart: true,
  max_restarts: 10,
  watch: false,
  env: { PORT: '5000' },
}
```

Then the workflow becomes `npm run build` → `pm2 restart sort-server`. Drop `wait_ready` unless you add the ready signal.

### 10.2 MRF uses pnpm

`node_modules/ts-node-dev/lib/bin.js` may be hoisted to the workspace root rather than `server/node_modules`. Either point at the resolved path or switch to the `dist` variant above. Do not mix `pnpm install` with an npm lockfile.

### 10.3 MRF has one app, not two

Delete the `sort-client` app and the wrapper script. Single-app setups do not need the health gate. Keep `watch: false`, `max_restarts`, and the name prefix.

### 10.4 MRF's frontend is served by the backend in production

Then you do not need `sort-client` at all under PM2. Run the backend, open the single port. Keep the wrapper script only for the dev workflow.

### 10.5 MRF wants this for a real deployment

This document is dev-machine tooling. For production use a process manager with log rotation, boot autostart, multi-instance, and health-gated reload — PM2 cluster mode, systemd, or a container orchestrator. SMART explicitly labels its PM2 setup as development-only (`README.md:162`). Do not lift this config into production unchanged: `ts-node-dev`, `--respawn`, and `NODE_ENV` unset are all dev-mode choices.

### 10.6 Not Windows

On Linux/macOS, drop the `.cmd`-avoidance workaround and use the plain binary. `pm2 startup` works natively there:

```bash
pm2 startup            # prints a command to run as root
pm2 save
```

---

## 11. Acceptance criteria

MRF's PM2 setup is complete when all of these hold:

1. `npm run pm2:start` brings up MRF's backend and frontend with no manual steps.
2. `pm2 list` shows MRF's apps `online` alongside SMART's, with distinct names.
3. `http://localhost:5000/api/health` returns `200`.
4. `http://localhost:5174` returns `200`.
5. `npm run pm2:stop` stops MRF only; SMART keeps serving.
6. `npm run pm2:restart` restarts MRF only; SMART's uptime is unchanged.
7. Killing the backend PID results in an automatic restart.
8. `npx pm2 logs sort-server --lines 50 --nostream` contains no errors.
9. `ecosystem.config.cjs` is committed and contains no secrets.
10. `npm run dev` still works as before, unchanged.

---

## Appendix A: File manifest

| File | Status | Purpose |
|---|---|---|
| `ecosystem.config.cjs` | New, committed | PM2 process list |
| `scripts/wait-for-server.cjs` | New, committed | Health-gated Vite launcher |
| `package.json` | Modified | `pm2:*` scripts |
| `server/src/index.ts` | Optional hunk | `process.send("ready")` |
| `.gitignore` | Unchanged | Already covers `logs`, `*.log`, `node_modules`, `dist` |

## Appendix B: References in SMART and SORT

| Reference | What it shows |
|---|---|
| `SMART_FINAL_CAPSTONE/ecosystem.config.cjs:1-40` | Three-app list: `server`, `client`, `opencode-web` |
| `SMART_FINAL_CAPSTONE/ecosystem.config.cjs:14` | `NODE_ENV: 'production'` for the PM2 backend path |
| `SMART_FINAL_CAPSTONE/scripts/wait-for-server.cjs:1-42` | Original health gate |
| `SMART_FINAL_CAPSTONE/package.json:10-14` | `pm2:*` scripts using `all` |
| `SMART_FINAL_CAPSTONE/server/src/index.ts:252-255` | `process.send("ready")` |
| `SMART_FINAL_CAPSTONE/README.md:146-162` | Documented user-facing setup |
| `SMART_FINAL_CAPSTONE/docs/GRADE_PIPELINE_ALIGNMENT_FIX_PLAN_2026-11-16.md:78-91` | "Restart only `server`, never `pm2 restart all`" |
| `SORT/ecosystem.config.cjs:1-30` | Prefixed, port-isolated variant |
| `SORT/scripts/wait-for-server.cjs:1-48` | Health gate with `--strictPort` on 5174 |
| `SORT/package.json:11-15` | Scoped `pm2:stop` / `pm2:restart` |
