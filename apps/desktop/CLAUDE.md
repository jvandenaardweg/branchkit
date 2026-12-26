# apps/desktop — Electron app (main + preload + React 19 renderer)

**Beta.** The main product is the standalone CLI in `apps/cli` (`branchkit`); this app and its
own CLI (`branchkit-desktop`) stay separate from it.

Local, multi-project topology UI (React Flow). Config is stored via electron-store with
the connection secret encrypted through `safeStorage`; the graph is derived live from
git and Postgres catalogs. Runs locally only: IPC handlers trust the local renderer,
which reaches main exclusively through the typed `window.api` bridge
(`src/shared/api.ts` + `src/preload/index.ts`); the wire shape of every invoke/send
channel is `IpcInvokeContract`/`IpcSendContract` in `api.ts`, enforced on BOTH sides
(main's generic `handle`/`on`, preload's `invoke`/`send`). Electron-free node infra
(git, pg-client, pg-tool-runner, migration-factory, integration templates) lives in
`packages/node` (`@branchkit/node`) — **`src/cli` must never import `src/main`**
(oxlint-enforced).

## src/main

- **Topology**: `topology.ts` assembles the graph from `@branchkit/node`'s git +
  pg-client;
  `topology-service.ts` owns the **single** active-project poll (configurable via
  Settings → General, default 8s, backing off to a 30s floor when Postgres is
  unreachable) and pushes to both the renderer (IPC `topology:update`)
  and the tray so they never diverge; `snapshot-run-state.ts` merges the in-flight/failed
  snapshot-rebuild state into every graph; `fetch-service.ts` owns the opt-in background
  `git fetch origin` loop (per-project cadence via `autoFetchIntervalMinutes`, non-interactive,
  quiet failures) plus the manual Fetch now fetch, recording attempts in
  `origin-fetch-state.ts`, which topology-service merges into every graph
  (`graph.originFetch`); `git-watcher-service.ts` watches the active project's shared
  gitdir (recursive `fs.watch`, debounced) so external git activity — a terminal
  fetch/checkout/worktree add — refreshes the topology within ~300ms instead of the
  next poll tick (it only observes: beyond one read-only `rev-parse --git-common-dir` to locate the
  gitdir it never runs git, never fetches; every failure
  degrades to poll-only); `migration-scan-cache.ts` caches immutable
  migration SQL scans across poll ticks; `migration-diff.ts` builds the on-demand full
  schema diff for one worktree.
- **Actions**: `action-service.ts` is the one entry point for running an action (shared
  by the window's IPC handler and the tray; one in-flight/cancel registry; fires
  `notifications.ts` on completion) — factory-over-ports (`createActionService(ports)` +
  a delegating default instance, like topology-service); `actions.ts` maps an
  `ActionRequest` — incl. `ensure` — onto core's `worktree-ops`/`worktree-provision`
  and streams events. Both compose core's ops context through
  `@branchkit/node/worktree-ops-factory` — the SAME factory the CLI uses, so the two
  surfaces cannot wire connector/tools/adapter differently.
- **Postgres tools**: the electron-free runner/probing moved to `@branchkit/node`
  (`pg-tool-runner`, `pg-major`; bundled binaries under
  `resources/pg/<platform>-<arch>/<major>/`, vendored by
  `scripts/vendor-pg-binaries.mjs` — in CI at release time; `darwin-arm64` is committed
  as a dev seed, other platform+arch combos vendor once locally); `pg-tools.ts` here is
  only the electron path resolution (`pgRootDir`). No Docker required.
- **Config**: `config-store.ts` (+ `config-store-electron.ts` wiring, `store.ts`
  process-wide singleton) validating via core's `project-schema`; `repo-inspect.ts`
  (pure first-run inspection of a picked repo dir); `migration-factory.ts`.
- **Zero-click provisioning**: `cli-config.ts` exports non-secret settings to
  `<userData>/cli-projects.json` for `branchkit-desktop` (**security-sensitive file**: a
  project's `injection.command` is later run via `sh -c`, so write access to it — or to
  `$BRANCHKIT_CONFIG` — is a code-execution boundary, like a repo's git hooks);
  `cli-install[-model].ts` writes
  the `~/.local/bin/branchkit-desktop` shim; `integrations.ts` (over `@branchkit/node`'s
  `integration-templates` / `integration-config`) detects + merges hook config
  (`.claude/settings.json`, `.cursor/worktrees.json`, `.codex/hooks.json`) into the
  managed repo;
  `auto-provision-model.ts` / `auto-provision-service.ts` are the opt-in poll backstop
  (auto-ensure DB-less worktrees, auto-drop orphans; attempt caps + cooldown).
- **Tray** (designed for macOS; degrades gracefully on Linux — creation failures are
  caught, the attention count rides the tooltip, freshness rides the poll push):
  `tray.ts` renders the native menu from the pure `tray-model.ts`,
  which reuses core's `promote-presentation` so tray verdicts match the window, and
  orders worktrees by last commit date like the dashboard. Icons are baked per tone ×
  light/dark appearance (`tray-icons.ts` + `scripts/make-tray-icons.mjs`) and
  re-selected on `nativeTheme` changes. The active project is persisted
  (`lastActiveProjectId`) so the tray works with the window closed.
- **What reaches the shell or the file system** checks what the renderer sent first: `openExternal` takes
  http(s) links only, and reveal opens only folders of known worktrees. Do the same in a new IPC handler.
- **Hardening/misc**: `app-url-policy.ts` (single definition of the app's own renderer
  URL, shared by the navigation lock and IPC sender validation); `github-avatar.ts`
  (avatars fetched in main because the renderer CSP forbids remote images);
  `login-items.ts` / `login-item-model.ts` (launch at login); `updater.ts`, `ipc.ts`,
  `index.ts`.

## src/shared, src/renderer, src/cli

- `src/shared/` — `api.ts` (the IPC channel contract) and `domain.ts` (shared types; the
  migration/provenance/drift types are **type-only re-exports from core**, not re-declared).
- `src/renderer/` — the React UI (components / hooks / lib). The project screen is a
  Conductor-style layout: the active project's worktrees are sidebar rows (verdict dot +
  git drift line, ⌘1–⌘9), the canvas keeps the top pane, and the selected node's detail
  fills the full width below the seam — a worktree's pane is tabbed (Overview · Schema
  changes · Data changes); no selection shows the project overview. Selection + tab live
  in the project route's search params (`?sel`/`?tab`, validated in
  `lib/selection.ts`); the single `useTopology` subscription is hoisted into
  `TopologyDataProvider` (mounted in `_shell`), gated on the topology route MATCH — not
  the raw `$projectId` param — so edit/settings screens never repoint main's poll/tray.
  Promote-safety presentation comes from `@branchkit/core/promote-presentation`; do
  **not** re-derive it. UI conventions live in `.claude/rules/ui-conventions.md`.
- `src/cli/` — `branchkit-desktop`, the app's own Docker-free CLI (`ensure|create|drop|promote|status|removed|
  list|refresh|backup [list|drop|restore]|orphans|sweep|hook|claude-create|claude-remove|
  codex-setup`),
  commander-based (`program.ts` routes; `commands-base.ts` holds the shared
  deps/resolution + confirm gate, `commands.ts` the worktree bodies,
  `commands-server.ts` the project-targeted bodies, `commands-hooks.ts` the agent-hook
  wrappers; `output.ts` renders),
  bundled to `resources/cli/branchkit.cjs` by `build:cli` (which injects the version),
  shipped in the app, and installed onto PATH via Settings → "Install command-line tool".
  Destructive commands confirm on a TTY / take `--yes`; every command except the agent-hook
  ones (`hook`, `claude-create`, `claude-remove`, `codex-setup`: fixed stdout contracts) takes
  `--json` (stdout stays data-only, progress renders on stderr as a checklist when TTY); exit
  codes are 0 ok / 1 failed / 2 usage-or-guard-refusal. `status` and `promote` take
  `--fetch` (explicit foreground `git fetch origin` before resolving origin state;
  fetch failure = exit 1). It resolves the connection from
  `--url` → `DATABASE_URL` → the primary checkout's `.env`, and non-secret project
  settings from `<userData>/cli-projects.json` (falling back to
  `defaultNamingForBase`-derived defaults), so CLI and app can never derive different
  names or policies. Dev: `pnpm --filter=@branchkit/desktop exec tsx src/cli/index.ts <cmd>`.

## Commands

```bash
pnpm --filter=@branchkit/desktop exec vitest run src/main/actions.test.ts   # single test
pnpm --filter=@branchkit/desktop compile     # build:cli + electron-vite build
pnpm --filter=@branchkit/desktop dist        # package with electron-builder
```
