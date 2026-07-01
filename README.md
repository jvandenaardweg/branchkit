# pg-worktrees

Per-worktree Postgres database manager. Gives every git worktree its own Postgres
database, instantly cloned from an idle snapshot of a base database, so branches never
stomp each other's schema or data.

This repo is the standalone home for the tool (extracted from an in-repo dev tool),
reshaped into a configurable, multi-project Electron desktop app.

## Structure

- `packages/core` — shared, framework-agnostic worktree logic: naming
  (`worktree-naming.ts`), migration assessment / drift (`worktree-migrations.ts`), the
  Docker/psql operations CLI (`worktree-db.ts`) and the in-process equivalent
  (`worktree-ops.ts`): refresh / backup / drop-backup / create / ensure / drop / promote / list.
- `apps/desktop` — the Electron desktop app (main + preload + React 19 renderer). Runs DB
  operations in-process against bundled `pg_dump`/`pg_restore`. Run with `pnpm desktop`.

## Getting started

```bash
nvm use
pnpm install
cp .env.example .env   # point DATABASE_URL at your local Postgres
pnpm desktop
```

## Toolchain

pnpm workspaces + Turborepo. Biome for lint/format. Vitest for tests. Node >= 24.

## CLI

From the repo root (loads `.env`):

```bash
pnpm worktree:db:list
pnpm worktree:db:create   -- --worktree <path>
pnpm worktree:db:ensure   -- --worktree <path>
pnpm worktree:db:refresh
pnpm worktree:db:promote  -- --worktree <path>
```

## Next steps (Electron migration)

The core logic and UI here are the source material for a standalone Electron app:
in-process main-process services (git + pg + bundled libpq binaries) behind IPC,
a multi-project sidebar, pluggable migration adapters, and OS-keychain credential
storage. See the migration handoff plan for details.
