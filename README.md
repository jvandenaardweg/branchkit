# pg-worktrees

Database branching for your local Postgres. Branch your database the way you branch
your code: every git worktree/branch gets its own database branch — instantly cloned
from an idle snapshot of a base database — so branches never stomp each other's schema
or data. It manages databases, not worktrees: git worktrees/branches are only how
database branches are named and discovered.

This repo is the standalone home for the tool (extracted from an in-repo dev tool),
reshaped into a configurable, multi-project Electron desktop app.

## Structure

- `packages/core` — shared, framework-agnostic database-branching logic: naming
  (`worktree-naming.ts`), migration assessment / drift (`worktree-migrations.ts`), the
  Docker/psql operations CLI (`worktree-db.ts`) and the in-process equivalent
  (`worktree-ops.ts`): refresh / backup / drop-backup / restore-backup / create / ensure / drop / promote / list.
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
pnpm worktree:db:restore-backup -- <name>
```

## History

The tool started as an in-repo dev script and was reshaped into the standalone Electron
app in `apps/desktop`. The migration handoff plan is preserved in
[ELECTRON_APP_PLAN.md](ELECTRON_APP_PLAN.md) (historical).
