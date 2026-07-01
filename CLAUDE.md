# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`pg-worktrees` is a per-worktree Postgres database manager: it gives every git worktree
its own Postgres database, instantly cloned from an idle snapshot of a base database, so
parallel branches never stomp each other's schema or Prisma migration history. It targets
a **Prisma-based** managed repo (the default base DB is `acme_development`).

The repo is being reshaped from an extracted in-repo dev tool into a standalone,
multi-project Electron app; `apps/worktree-ui` is the current Next.js reference
implementation the Electron app is being built from.

## Commands

Node >= 24 (`nvm use` reads `.nvmrc`), pnpm workspaces + Turborepo. Run from repo root:

```bash
pnpm install
cp .env.example .env      # point DATABASE_URL at your local Postgres
pnpm worktree:ui          # start the reference UI at http://localhost:3015

pnpm build                # turbo run build (note: worktree-ui has NO build task — see below)
pnpm type-check           # tsc --noEmit across workspaces
pnpm lint                 # biome lint --write across workspaces
pnpm format               # biome check --write across workspaces
pnpm test                 # turbo run test (vitest; only packages/core has tests)
```

Single test (tests live only in `packages/core`):

```bash
pnpm --filter=@pg-worktrees/core exec vitest run src/worktree-naming.test.ts
pnpm --filter=@pg-worktrees/core exec vitest run -t "assessMigrationStatus"   # by name
pnpm --filter=@pg-worktrees/core exec vitest                                  # watch mode
```

Database CLI (root scripts load `.env` via dotenv; each targets a worktree by path):

```bash
pnpm worktree:db:list
pnpm worktree:db:refresh                      # rebuild snapshot from base (pg_dump | pg_restore)
pnpm worktree:db:create   -- --worktree <path>   # drop + re-clone from snapshot (destructive)
pnpm worktree:db:ensure   -- --worktree <path>   # idempotent: clone only if missing, never drops data
pnpm worktree:db:promote  -- --worktree <path>   # replace base + snapshot with this branch's DB
pnpm worktree:db:drop     -- --worktree <path>
```

The CLI runs Postgres client tools (`psql`/`pg_dump`/`pg_restore`) inside an ephemeral
`postgres:16` Docker container reaching the host via `host.docker.internal`, so **Docker is
required** but a host-side psql install is not.

## Architecture

Two workspaces. The critical rule is that **all naming and migration logic lives in
`packages/core` and is imported by both the CLI and the UI**, so the UI can never predict a
database name or promote-safety verdict that differs from what the CLI actually does.

### `packages/core` — framework-agnostic source of truth

- `src/worktree-db.ts` — the CLI that actually mutates databases (refresh / backup /
  drop-backup / create / ensure / drop / promote / list). This is the only place that
  performs destructive DB operations. It is `tsx`-run, self-documenting via the header comment.
- `src/worktree-naming.ts` — the naming contract: `BASE_DB`, `SNAPSHOT_DB`,
  `DEV_DB_PREFIX`, `slugifyBranch`, `devDbNameForBranch`, backup naming, slug-collision
  detection. Has **no dependencies** so it is safe to import from both the tsx CLI and the
  Next app.
- `src/worktree-migrations.ts` — migration drift assessment (`assessMigrationStatus`,
  `migrationsBehind`, `listOnDiskMigrations`) that decides promote-safety. Prisma migrations
  are expected at `packages/database/prisma/schema/migrations` inside each managed worktree.

### `apps/worktree-ui` — Next.js 16 / React 19 reference UI

A **local-only, stateless** topology UI (React Flow) over the CLI. It stores nothing; every
render is derived live from git (`git worktree list`, per-worktree `git show`/`rev-list`/
`status`) and Postgres catalogs (`pg_database`, `pg_stat_activity`, `shobj_description`).

- `lib/topology.ts` assembles the graph from git + pg; `lib/git.ts`, `lib/pg.ts`,
  `lib/migrations.ts` are the data sources; `lib/actions.ts` spawns the CLI and streams
  output over SSE with `AbortSignal`-based process-tree kill on client disconnect.
- `lib/constants.ts` re-exports from `@pg-worktrees/core` — do **not** duplicate naming/
  migration constants in the UI; import them.
- API routes: `GET /api/topology`, `POST /api/actions` (SSE), `POST /api/reveal`,
  `POST /api/prune`.

### The four database roles (all on one local Postgres server)

| Role | Name pattern | Purpose |
|---|---|---|
| base | `acme_development` | Authoritative live dev DB; source of truth for data. |
| snapshot | `acme_snapshot` | Idle point-in-time copy of base; exists only to be cloned. |
| worktree | `acme_dev_<branch-slug>` | Per-worktree clone (`CREATE DATABASE … TEMPLATE snapshot`). |
| backup | `acme_development_bak_<timestamp>` | Safety copy of base, taken automatically before a promote. |

Worktree DBs clone from the **snapshot**, not base, because `CREATE … TEMPLATE` requires the
template to have zero active connections and the dev server is always connected to base.

## Conventions and invariants

- **Never guess database names or reimplement migration logic in the UI.** Import from
  `@pg-worktrees/core`. This is the single most important rule.
- **Promote is guarded identically in CLI and UI** via `assessMigrationStatus`: it is refused
  when the worktree DB has migrations not on the main checkout (`ahead`), is missing
  migrations main has (`behind`), or has on-disk-but-unapplied migrations (`pending`).
  Promote-safety is compared against the **primary worktree**, not the process's cwd.
- **DB names are string-interpolated into SQL** run by psql, so every name must pass
  `assertSafeIdentifier` / originate from `slugifyBranch`. Preserve these guards when
  touching `worktree-db.ts`.
- **Provenance is stored in the databases themselves** as a JSON `COMMENT ON DATABASE`
  (read via `shobj_description`) — there is no datastore and no migrations for the tool itself.
- **The managed repo can differ from where the tool runs**: `WORKTREE_REPO_DIR` / `--repo`
  selects it, the connection comes from `DATABASE_URL`, and the target worktree is addressed
  by `--worktree <path>` (worktrees may live outside the repo, e.g. under `~/.cursor/worktrees`).
- **`worktree-ui` intentionally has no `dev`/`build` turbo task**, so it is excluded from
  `pnpm dev` / `pnpm build` and never starts per-worktree. Run it once, by hand, from the
  primary checkout. Its dev server binds `127.0.0.1` and the API routes have **no auth** —
  never expose the port beyond localhost.
- Tooling: **Biome** (via `ultracite`) for lint/format — 2-space indent, line width 140,
  double quotes, semicolons. **Vitest** for tests.

---

# Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.
