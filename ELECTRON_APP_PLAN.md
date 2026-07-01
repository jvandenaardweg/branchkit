---
name: Electron database-branching manager
overview: Build a standalone, generic, multi-project Electron desktop app (a new apps/desktop in the pg-worktrees monorepo) on top of the already-extracted @pg-worktrees/core, providing database branching for any repo's local Postgres (one database branch per git worktree/branch), using bundled libpq binaries (no Docker), a pluggable migration adapter (Prisma first), and OS-keychain-backed credential storage.
todos:
  - id: scaffold
    content: "Add apps/desktop (electron-vite + React + TS) to the pg-worktrees monorepo; wire Tailwind v4 (port globals.css tokens) + @xyflow/react; add electron-builder + electron-updater; pg + electron-store deps"
    status: pending
  - id: core-domain
    content: "Refactor @pg-worktrees/core DB ops out of the tsx CLI (worktree-db.ts) into importable, event-emitting functions (onEvent); genericize naming via per-project config; keep ahead/behind/pending promote guard. Naming/migrations modules, WORKTREE_REPO_DIR/--repo, and resolveConnection already exist"
    status: pending
  - id: pg-tooling
    content: "Implement Postgres layer: pg client for all queries + CREATE DATABASE TEMPLATE + combined terminate/clone; bundle per-arch pg_dump/pg_restore via extraResources for refresh/backup/promote; port listDatabases/getAppliedMigrations and friendly unreachable-error handling from apps/worktree-ui/lib/pg.ts"
    status: pending
  - id: config-secrets
    content: Implement ProjectConfig store (electron-store) with baseConnectionString encrypted via safeStorage; add test-connection (verify CREATE DATABASE + pg_terminate_backend privileges)
    status: pending
  - id: migration-adapter
    content: Define MigrationAdapter interface; implement PrismaMigrationAdapter (configurable migrationsPath + _prisma_migrations) and NoneAdapter (disables drift/promote-guard with a warning)
    status: pending
  - id: main-ipc
    content: "Build main-process services + IPC: projects CRUD, topology:get (port buildTopology/git from apps/worktree-ui/lib parametrized by repoDir), action:run/cancel with per-runId streamed events + AbortController, reveal via shell.openPath, git:prune"
    status: pending
  - id: preload-bridge
    content: Add preload contextBridge exposing a typed window.api for all IPC channels + the action-event subscription
    status: pending
  - id: renderer-ui
    content: Port apps/worktree-ui components (topology canvas/nodes/detail-panel/table/activity-log/status-pill) into the renderer; rewire hooks from fetch+SSE to window.api; add multi-project sidebar, project config forms, first-run empty state
    status: pending
  - id: injection
    content: "Implement injection modes: display/copy connection string always; optional per-project file+key write (generalized patchEnvDatabaseUrl)"
    status: pending
  - id: packaging
    content: Configure electron-builder (mac arm64+x64, hardened runtime, notarization) and electron-updater (GitHub Releases); add update-check UX and README with server-version + single-server-per-project constraints
    status: pending
isProject: false
---

# Electron Database-Branching Manager — Migration Handoff

The standalone monorepo already exists (this repo, `pg-worktrees`). The in-repo tool has
been extracted into `@pg-worktrees/core` plus a `@pg-worktrees/worktree-ui` reference app.
This plan covers building the **Electron desktop app** (`apps/desktop`) on top of that core,
and finishing the genericization. It names every source file to port and the exact work
required. See also [CLAUDE.md](CLAUDE.md) for repo conventions/invariants.

## Current state (already done — do not redo)

- Monorepo: pnpm workspaces + Turborepo + Biome (via `ultracite`) + Vitest, Node >= 24.
  Root: [package.json](package.json), [pnpm-workspace.yaml](pnpm-workspace.yaml),
  [turbo.json](turbo.json), [tsconfig.base.json](tsconfig.base.json), [biome.json](biome.json),
  [.env.example](.env.example), [README.md](README.md), [CLAUDE.md](CLAUDE.md).
- `@pg-worktrees/core` ([packages/core](packages/core)): the framework-agnostic source of
  truth. `src/worktree-naming.ts`, `src/worktree-migrations.ts` (+ tests, all passing),
  `src/worktree-db.ts` (the CLI). `package.json` exports `./*` -> `./src/*.ts`.
- `@pg-worktrees/worktree-ui` ([apps/worktree-ui](apps/worktree-ui)): the Next.js 16 / React 19
  reference UI (React Flow topology, detail panel, dashboard table, activity log), consuming
  `@pg-worktrees/core`. Runs via `pnpm worktree:ui` (http://localhost:3015).
- Already generic: `WORKTREE_REPO_DIR` / `--repo` selects the managed repo (not the tool's own
  cwd); `resolveConnection` prefers `DATABASE_URL` over a repo `.env`; git ops are parametrized
  by repo dir in both [apps/worktree-ui/lib/git.ts](apps/worktree-ui/lib/git.ts) and the CLI.
- Still to genericize: naming defaults are acme-flavored (`BASE_DB=acme_development`),
  the Prisma migrations path is hardcoded (`packages/database/prisma/schema/migrations`), and the
  DB ops still shell out to `psql`/`pg_dump`/`pg_restore` inside a `postgres:16` Docker container.

## Source material (behavior to preserve)

Read these first — they are the entire behavior to preserve:

- CLI (all DB mutation logic): [packages/core/src/worktree-db.ts](packages/core/src/worktree-db.ts) —
  `refresh`, `backup`, `drop-backup`, `create`, `ensure`, `drop`, `promote`, `list`; clone via
  `CREATE DATABASE ... TEMPLATE`; dump/restore via psql/pg_dump/pg_restore in an ephemeral
  `postgres:16` Docker container; `--repo`/`WORKTREE_REPO_DIR`, `resolveConnection`.
- Naming: [packages/core/src/worktree-naming.ts](packages/core/src/worktree-naming.ts)
  (`slugifyBranch`, `devDbNameForBranch`, `backupDbName`, `isBackupDbName`, `parseBackupTimestamp`,
  `findSlugCollisions`, `BASE_DB`, `SNAPSHOT_DB`, `DEV_DB_PREFIX`, `BACKUP_INFIX`,
  `MAX_IDENTIFIER_LENGTH`) + tests.
- Migrations: [packages/core/src/worktree-migrations.ts](packages/core/src/worktree-migrations.ts)
  (`assessMigrationStatus`, `migrationsBehind`, `listOnDiskMigrations`, `MIGRATIONS_RELATIVE_PATH`)
  + tests.
- UI + server glue in [apps/worktree-ui](apps/worktree-ui): `lib/topology.ts` (assembles graph from
  git + pg), `lib/git.ts`, `lib/pg.ts` (uses `pg`), `lib/actions.ts` + `app/api/actions/route.ts`
  (SSE stream), `app/api/topology/route.ts`, `app/api/reveal/route.ts`, `app/api/prune/route.ts`,
  `components/*` (React Flow topology canvas, detail panel, dashboard table, activity log, status
  pills, nodes), `app/globals.css` (design tokens).

## Locked decisions (do not revisit)

- Fully generic: any repo / any ORM / any framework. Postgres-only DB engine.
- Bundle libpq client binaries (`psql`/`pg_dump`/`pg_restore`) per macOS arch — no Docker.
- Pluggable migration adapter; ship a Prisma adapter; when a project has no adapter, drift +
  promote-guard are silently disabled.
- DB-only: discover worktrees via `git worktree list`; never create/remove worktrees.
- Multi-project: sidebar switcher; each project has its own connection + config.
- Lives in this `pg-worktrees` monorepo as a new `apps/desktop`, consuming `@pg-worktrees/core`
  (do not fork the core logic).
- DB->worktree wiring: default display/copy; optional per-project file-write (configurable file + key).
- macOS only (arm64 + x64). Signed installers + auto-update. Secrets in OS keychain.

Assumptions: one Postgres server per project (base connection defines the server; all
snapshot/worktree/backup DBs live on it — required for `TEMPLATE`). Bundle a recent
`pg_dump`/`pg_restore` (>= any supported server major) and document a minimum server version.

## Target architecture

The Electron app is a new `apps/desktop` in this monorepo. Its main process imports the ported
ops from `@pg-worktrees/core`; the renderer reuses the React UI from `apps/worktree-ui`.

```mermaid
flowchart TD
  subgraph renderer [Renderer: React + Vite]
    Sidebar[Project sidebar]
    Canvas[Topology canvas + detail panel]
    ConfigUI[Project config forms]
  end
  subgraph preload [Preload: contextBridge]
    API[window.api typed bridge]
  end
  subgraph main [Main process]
    IPC[IPC handlers]
    Projects[Project + settings store]
    Secrets[safeStorage keychain]
    Topo[Topology service: git + pg]
    Ops["@pg-worktrees/core ops: clone/drop/promote/backup/refresh"]
    Adapters[Migration adapters: prisma, none]
    Bins[Bundled pg_dump / pg_restore]
    PG[(pg client)]
  end
  Sidebar --> API
  Canvas --> API
  ConfigUI --> API
  API <--> IPC
  IPC --> Projects
  IPC --> Topo
  IPC --> Ops
  Projects --> Secrets
  Topo --> PG
  Topo --> Adapters
  Ops --> PG
  Ops --> Bins
  Ops --> Adapters
```

Key shift: the reference app spawns `pnpm --filter=@pg-worktrees/core worktree:db:*` (see
[apps/worktree-ui/lib/actions.ts](apps/worktree-ui/lib/actions.ts)). In the desktop app there is
no pnpm spawn — the ported ops run in-process in the Electron main process and stream progress
over IPC.

## Milestone 1 — Add apps/desktop (electron-vite)

- `electron-vite` + React + TypeScript (main / preload / renderer split, HMR), added as a new
  workspace under `apps/desktop` (update [pnpm-workspace.yaml](pnpm-workspace.yaml) globs already
  cover `apps/*`). Depend on `@pg-worktrees/core` (`workspace:*`).
- Reuse `@xyflow/react` and Tailwind v4; port design tokens from
  [apps/worktree-ui/app/globals.css](apps/worktree-ui/app/globals.css).
- `electron-builder` (mac dmg+zip, hardened runtime, notarization) + `electron-updater`
  (GitHub Releases feed). `pg` and `electron-store` as deps; `pg` stays main-process only.

## Milestone 2 — Make @pg-worktrees/core ops importable + genericize

Naming (`worktree-naming.ts`) and migration assessment (`worktree-migrations.ts`) are already
plain, importable modules — reuse them directly. The remaining work is the DB ops:

- Refactor the operations in [packages/core/src/worktree-db.ts](packages/core/src/worktree-db.ts)
  out of the tsx CLI wrapper into importable functions the Electron main can call. Two critical
  changes:
  - Replace `console.log` progress with an injected `onEvent(event)` callback so progress streams
    to the UI (the CLI entrypoint can keep a thin console adapter).
  - Replace the Docker/psql layer (`dockerPgArgs`, `runPgTool`, `runSql`, `streamDumpRestore`,
    `terminateConnections`, `databaseExists`) with the `pg` client for all SQL (including
    `CREATE DATABASE ... TEMPLATE` and the combined terminate+clone) and bundled
    `pg_dump | pg_restore` (Milestone 3) for `refresh`/`backup`/`promote`.
- Genericize naming: replace the module-level constants (`BASE_DB`, `SNAPSHOT_DB`, `DEV_DB_PREFIX`,
  `BACKUP_INFIX`) with a per-project `naming` config passed into `devDbNameForBranch(cfg, branch)`,
  `backupDbName(cfg, ts)`, `isBackupDbName(cfg, name)`. Keep `slugifyBranch`, `findSlugCollisions`,
  `MAX_IDENTIFIER_LENGTH`, `assertSafeIdentifier`, and the `ahead`/`behind`/`pending` promote guard.
- Connection already resolves from `DATABASE_URL` via `resolveConnection`; in the desktop app it
  comes from project config (Milestone 4) instead. `getMainWorktreeRoot`/`getBranchForPath` stay
  (git-based), parametrized by the project repo dir (already supported via `--repo`).

## Milestone 3 — Postgres tooling

- All reads/clones use `pg` (port [apps/worktree-ui/lib/pg.ts](apps/worktree-ui/lib/pg.ts):
  `listDatabases`, `getAppliedMigrations`, connection-string builder; keep the friendly
  unreachable-error messages already present there).
- Bundle `pg_dump`/`pg_restore` per arch under `resources/pg/<arch>/`; include via electron-builder
  `extraResources`; resolve path with `app.isPackaged ? process.resourcesPath : <devPath>`.
  PostgreSQL license permits redistribution. Only `refresh`/`backup`/`promote` need these; stream
  them with `spawn` and surface errors if a binary/arch is missing.

## Milestone 4 — Config + secrets

Per-project config schema (persisted in `electron-store`; the connection secret encrypted via
Electron `safeStorage`, which is macOS-Keychain-backed):

```ts
interface ProjectConfig {
  id: string;
  name: string;
  repoDir: string;                 // all git ops run with -C repoDir (maps to WORKTREE_REPO_DIR/--repo)
  baseConnectionString: string;    // secret -> safeStorage ciphertext (maps to DATABASE_URL)
  naming: { baseDbName: string; snapshotDbName: string; devDbPrefix: string; backupInfix: string };
  migration: { type: "prisma" | "none"; migrationsPath?: string };
  injection: { mode: "display" | "file"; targetFile?: string; key?: string };
}
```

Include a "test connection" action (must confirm the role can `CREATE DATABASE` +
`pg_terminate_backend`).

## Milestone 5 — Migration adapter interface

```ts
interface MigrationAdapter {
  listOnDiskMigrations(worktreeDir: string): Promise<string[]>;
  listAppliedMigrations(client: PgClient, dbName: string): Promise<string[] | null>;
}
```

- `PrismaMigrationAdapter`: scans `migrationsPath` (default `prisma/migrations`, configurable — the
  current hardcoded `MIGRATIONS_RELATIVE_PATH` becomes this config) and reads `_prisma_migrations`
  (port the query from `getAppliedMigrations`).
- `NoneAdapter`: returns `[]` / `null` -> topology shows no drift and the detail panel omits the
  promote-guard (promote allowed with an explicit "no migration adapter — cannot verify schema
  safety" warning). Preserve the `behind`/`ahead`/`pending` semantics whenever an adapter is present.

## Milestone 6 — Main process services + IPC

Replace the four Next API routes with IPC channels exposed via preload (`window.api`):

- `projects:list|add|update|remove|testConnection`
- `topology:get(projectId)` -> port `buildTopology` from
  [apps/worktree-ui/lib/topology.ts](apps/worktree-ui/lib/topology.ts) and
  [apps/worktree-ui/lib/git.ts](apps/worktree-ui/lib/git.ts) (all git calls parametrized by `repoDir`).
- `action:run(projectId, ActionRequest)` -> runs a ported op; stream events via
  `webContents.send('action:event:'+runId, event)`; keep a `Map<runId, AbortController>` and
  `action:cancel(runId)` (port the abort/kill semantics from `runAction` in
  [apps/worktree-ui/lib/actions.ts](apps/worktree-ui/lib/actions.ts)).
- `reveal:path(path)` -> Electron `shell.openPath` (replaces
  [apps/worktree-ui/app/api/reveal/route.ts](apps/worktree-ui/app/api/reveal/route.ts)).
- `git:prune(projectId)` -> `git worktree prune` (replaces
  [apps/worktree-ui/app/api/prune/route.ts](apps/worktree-ui/app/api/prune/route.ts)).

## Milestone 7 — Renderer (port UI + multi-project shell)

- Port `apps/worktree-ui/components/*` largely as-is into the renderer: topology canvas, nodes,
  detail panel, dashboard table, status pills, activity log, connection field. Swap `fetch('/api/*')`
  + SSE parsing in `components/use-topology.ts` / `components/use-action-runner.ts` for `window.api`
  calls + the streamed `action:event` subscription.
- New: project sidebar/switcher, add/edit-project config forms, first-run empty state, connection-test UX.
- Injection: after `create`, show the per-worktree connection string (copy button); if
  `injection.mode === "file"`, also write it (generalize `patchEnvDatabaseUrl` into a file+key writer).

## Milestone 8 — Packaging + distribution

- electron-builder: macOS arm64 + x64, hardened runtime, entitlements, notarization (needs Apple
  Developer ID + notary credentials in CI env).
- electron-updater against GitHub Releases (`publish: github`); wire update-check + "restart to
  update" UX.
- README: setup, per-project config, minimum Postgres server version, the single-server-per-project
  constraint.

## Fate of apps/worktree-ui

The Next.js app stays as the reference implementation while the desktop app is built. Once
`apps/desktop` reaches parity, decide whether to keep `worktree-ui` as a lightweight web fallback
or retire it. Do not delete it as part of this migration.

## Out of scope for v1

Worktree creation/removal; non-Postgres engines; Windows/Linux; team/cloud sync (config is
per-user, local). Architect the migration adapter and DB layer behind interfaces so
engines/adapters can be added later, but implement only Postgres + Prisma + none.
