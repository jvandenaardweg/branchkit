# apps/desktop — Electron app (main + preload + React 19 renderer)

Local, multi-project topology UI (React Flow). Config is stored via electron-store with
the connection secret encrypted through `safeStorage`; the graph is derived live from
git and Postgres catalogs. Runs locally only: IPC handlers trust the local renderer,
which reaches main exclusively through the typed `window.api` bridge
(`src/shared/api.ts` + `src/preload/index.ts`).

## src/main

- **Topology**: `topology.ts` assembles the graph from `git.ts` + `pg-client.ts`;
  `topology-service.ts` owns the **single** active-project poll (configurable via
  Settings → General, default 8s, backing off to a 30s floor when Postgres is
  unreachable) and pushes to both the renderer (IPC `topology:update`)
  and the tray so they never diverge; `snapshot-run-state.ts` merges the in-flight/failed
  snapshot-rebuild state into every graph; `migration-scan-cache.ts` caches immutable
  migration SQL scans across poll ticks; `migration-diff.ts` builds the on-demand full
  schema diff for one worktree.
- **Actions**: `action-service.ts` is the one entry point for running an action (shared
  by the window's IPC handler and the tray; one in-flight/cancel registry; fires
  `notifications.ts` on completion); `actions.ts` maps an `ActionRequest` — incl.
  `ensure` — onto core's `worktree-ops`/`worktree-provision` and streams events.
- **Postgres tools**: `pg-tool-runner.ts` (electron-free `pg_dump | pg_restore` runner
  over bundled binaries under `resources/pg/<platform>-<arch>/<major>/`, vendored by
  `scripts/vendor-pg-binaries.mjs` — in CI at release time; `darwin-arm64` is committed
  as a dev seed, other platform+arch combos vendor once locally);
  `pg-tools.ts` (thin electron path resolution); `pg-major.ts` (probed server
  version → binary major). No Docker required.
- **Config**: `config-store.ts` (+ `config-store-electron.ts` wiring, `store.ts`
  process-wide singleton) validating via core's `project-schema`; `repo-inspect.ts`
  (pure first-run inspection of a picked repo dir); `migration-factory.ts`.
- **Zero-click provisioning**: `cli-config.ts` exports non-secret settings to
  `<userData>/cli-projects.json` for the standalone CLI (**security-sensitive file**: a
  project's `injection.command` is later run via `sh -c`, so write access to it — or to
  `$BRANCHKIT_CONFIG` — is a code-execution boundary, like a repo's git hooks);
  `cli-install[-model].ts` writes
  the `~/.local/bin/branchkit` shim; `integration-templates.ts` /
  `integration-config.ts` / `integrations.ts` detect + merge hook config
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
- **Hardening/misc**: `app-url-policy.ts` (single definition of the app's own renderer
  URL, shared by the navigation lock and IPC sender validation); `github-avatar.ts`
  (avatars fetched in main because the renderer CSP forbids remote images);
  `login-items.ts` / `login-item-model.ts` (launch at login); `updater.ts`, `ipc.ts`,
  `index.ts`.

## src/shared, src/renderer, src/cli

- `src/shared/` — `api.ts` (the IPC channel contract) and `domain.ts` (shared types; the
  migration/provenance/drift types are **type-only re-exports from core**, not re-declared).
- `src/renderer/` — the React UI (components / hooks / lib). Promote-safety presentation
  comes from `@branchkit/core/promote-presentation`; do **not** re-derive it. UI
  conventions live in `.claude/rules/ui-conventions.md`.
- `src/cli/` — the unified, Docker-free CLI (`ensure|create|drop|promote|status|removed|
  list|refresh|backup [list|drop|restore]|orphans|sweep|hook|claude-create|claude-remove|
  codex-setup`),
  commander-based (`program.ts` routes, `commands*.ts` implement, `output.ts` renders),
  bundled to `resources/cli/branchkit.cjs` by `build:cli` (which injects the version),
  shipped in the app, and installed onto PATH via Settings → "Install command-line tool".
  Destructive commands confirm on a TTY / take `--yes`; every command takes `--json`
  (stdout stays data-only, progress renders on stderr as a checklist when TTY); exit
  codes are 0 ok / 1 failed / 2 usage-or-guard-refusal. It resolves the connection from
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
