# Contributing to pg-worktrees

`pg-worktrees` is a database-branching tool for local Postgres, shipped as a macOS Electron
app. This document covers building it from source, the repo layout, and the dev-only Docker
CLI. For what the tool _does_ and how to use it, see the [README](README.md).

## Repo layout

Two workspaces (pnpm workspaces + Turborepo). The critical rule: **all naming and migration
logic lives in `packages/core` and is imported by both the app and the CLI**, so they can
never disagree on a database name or a promote-safety verdict.

- **`packages/core`** — framework-agnostic source of truth:
  - `worktree-naming.ts` — the naming contract (`BASE_DB`, `SNAPSHOT_DB`, `DEV_DB_PREFIX`,
    `slugifyBranch`, `defaultNamingForBase`, slug-collision detection).
  - `worktree-migrations.ts` — migration drift assessment (`assessMigrationStatus`).
  - `worktree-ops.ts` — the in-process DB operations the app runs (refresh / backup /
    create / ensure / drop / promote / list).
  - `worktree-db.ts` — the Docker/tsx CLI equivalent of those operations (dev path).
  - `worktree-provision.ts` — the single ensure-or-create + env-inject orchestrator.
  - `env-injection.ts` — writes `DATABASE_URL` (+ optional shadow) into a worktree's
    `.env.local`.
  - `promote-presentation.ts` — pure `MigrationStatus → label / tone / verdict`.
- **`apps/desktop`** — the Electron app (main + preload + React 19 renderer). Injects its
  Postgres connector and bundled `pg_dump` / `pg_restore` runner into core, renders the live
  topology graph, and hosts the menu-bar tray.

## Prerequisites

- Node ≥ 24 (`nvm use` reads `.nvmrc`)
- pnpm
- A local PostgreSQL server (point `DATABASE_URL` at it)

## Develop

```bash
nvm use
pnpm install
cp .env.example .env      # point DATABASE_URL at your local Postgres
pnpm desktop              # run the Electron app in dev (electron-vite dev)
```

Checks:

```bash
pnpm type-check    # tsc --noEmit across workspaces
pnpm lint          # biome lint --write (via ultracite)
pnpm format        # biome check --write
pnpm test          # vitest (packages/core and apps/desktop)
```

Single test:

```bash
pnpm --filter=@pg-worktrees/core exec vitest run src/worktree-naming.test.ts
pnpm --filter=@pg-worktrees/core exec vitest run -t "assessMigrationStatus"   # by name
pnpm --filter=@pg-worktrees/desktop exec vitest run src/main/actions.test.ts
```

## Build & package the app

The app is built and packaged from `apps/desktop`, not via the Turbo `build` task:

```bash
pnpm --filter=@pg-worktrees/desktop vendor:pg   # vendor per-arch pg_dump/pg_restore binaries
pnpm --filter=@pg-worktrees/desktop compile     # build:cli + electron-vite build
pnpm --filter=@pg-worktrees/desktop pack:dir    # unsigned local app bundle (no signing needed)
pnpm --filter=@pg-worktrees/desktop dist        # produce the signed .dmg + .zip (electron-builder)
```

`notarize: true` is set in `apps/desktop/electron-builder.yml`, but it **skips gracefully**
when the `APPLE_*` creds are absent — so `pack:dir` / `dist` still produce a working local
build without any signing setup. Provide `CSC_LINK` / `CSC_KEY_PASSWORD` +
`APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` to sign + notarize.

## Releasing

Releases are automated end-to-end (see `.github/workflows/`):

- **Conventional Commits are required on `main`.** [release-please](https://github.com/googleapis/release-please)
  derives the next version and the changelog from commit prefixes: `fix:` → patch, `feat:` →
  minor, `feat!:` / a `BREAKING CHANGE:` footer → major. `chore:` / `docs:` / `refactor:` /
  `test:` don't bump the version. A commit that doesn't move a version is fine — just keep the
  prefix.
- release-please maintains a rolling **release PR**; merging it tags `vX.Y.Z`, publishes a
  GitHub Release whose body is the changelog, and triggers `release-build.yml` to sign,
  notarize, and attach the macOS `.dmg` + `.zip` (+ `latest-mac.yml` for the in-app updater).
- The tag, `apps/desktop/package.json` version, and the release assets stay in lock-step;
  never hand-edit versions or delete a published release's `.zip` / `.blockmap` /
  `latest-mac.yml` (the updater resolves "latest" from them).

## The dev-only Docker CLI

Separate from the standalone `pg-worktrees` CLI the app installs onto your PATH, there's a
tsx-run CLI in `packages/core/src/worktree-db.ts`, driven by root `pnpm worktree:db:*`
scripts. It runs `psql` / `pg_dump` / `pg_restore` inside an ephemeral `postgres:16` Docker
container reaching the host via `host.docker.internal`, so **Docker is required** for these
(only). It is single-project and hardwired to the built-in default naming.

```bash
pnpm worktree:db:list
pnpm worktree:db:refresh                        # rebuild snapshot from base
pnpm worktree:db:create  -- --worktree <path>   # destructive: drop + re-clone from snapshot
pnpm worktree:db:ensure  -- --worktree <path>   # idempotent: clone only if missing
pnpm worktree:db:promote -- --worktree <path>   # guarded: back up base, then replace base + snapshot
pnpm worktree:db:restore-backup -- <name>       # restore a backup over base + snapshot (reversible)
pnpm worktree:db:drop    -- --worktree <path>
pnpm worktree:db:orphans                        # list clone DBs whose worktree is gone
pnpm worktree:db:sweep   -- --yes               # drop all orphaned clones (protected ones skipped)
```

## Architecture invariants

- **Never guess database names or reimplement migration logic in the app** — import from
  `@pg-worktrees/core`. This is the single most important rule.
- **Promote is guarded identically in the CLI and the app** via `assessMigrationStatus`,
  compared against the primary worktree.
- **DB names are string-interpolated into SQL**, so every name must pass
  `assertSafeIdentifier` / originate from `slugifyBranch`, and destructive ops must refuse
  the base/snapshot names.
- **Provenance lives in the databases** as a JSON `COMMENT ON DATABASE` — there is no
  datastore and no migrations for the tool itself.

The full architecture notes and renderer/UI conventions live in [CLAUDE.md](CLAUDE.md).

## History

The tool started as an in-repo dev script and was reshaped into the standalone Electron app
in `apps/desktop`. The migration handoff plan is preserved in
[ELECTRON_APP_PLAN.md](ELECTRON_APP_PLAN.md) (historical).
