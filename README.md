# pg-worktrees

Per-worktree Postgres database manager. Gives every git worktree its own Postgres
database, instantly cloned from an idle snapshot of a base database, so branches never
stomp each other's schema or data.

This repo is the standalone home for the tool (extracted from an in-repo dev tool). It
is being reshaped into a configurable, multi-project Electron desktop app — see the
handoff plan for the full target architecture.

## Structure

- `packages/core` — shared, framework-agnostic worktree logic: naming
  (`worktree-naming.ts`), migration assessment / drift (`worktree-migrations.ts`), and
  the database operations CLI (`worktree-db.ts`: refresh / backup / drop-backup /
  create / ensure / drop / promote / list).
- `apps/worktree-ui` — the existing Next.js topology UI (reference implementation the
  Electron app is being built from). Run with `pnpm worktree:ui` (http://localhost:3015).

## Getting started

```bash
nvm use
pnpm install
cp .env.example .env   # point DATABASE_URL at your local Postgres
pnpm worktree:ui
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
