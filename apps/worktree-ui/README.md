# @pg-worktrees/worktree-ui

A local-only **Worktree DB Manager** — a PlanetScale-style topology UI for giving every
git worktree its own Postgres database, so parallel branches stop fighting over one
shared local dev DB. It's a thin visual layer on top of the `worktree-db` CLI in
`@pg-worktrees/core`.

> Not deployed. There is intentionally **no** `dev`/`build` turbo task, so this app is
> excluded from `pnpm dev` / `pnpm build` and never starts per-worktree. You run it once,
> by hand, from your primary checkout.

---

## The pain point

We develop across several git worktrees at once (one per feature/branch), but locally
they all point at a **single** Postgres database (`acme_development`).

That single shared DB breaks the moment Prisma enters the picture:

- **Schema drift.** Branch A runs `prisma migrate` and mutates the schema branch B is
  running against. Branch B's code now talks to columns/tables it didn't create (or that
  no longer match), producing runtime errors that have nothing to do with B's changes.
- **Migration-history conflicts.** Prisma tracks applied migrations in `_prisma_migrations`.
  With one DB, that table is a global mutable singleton. Branch A's not-yet-merged
  migration gets recorded there; when branch B runs `migrate dev`, Prisma sees history
  the branch's files don't explain and wants to reset.
- **Destructive resets.** The usual "fix" — `migrate reset` — wipes the database. But our
  seed is only a thin slice of data; real development needs the full accumulated local
  dataset, which a reset throws away.

The naive workarounds (constantly resetting, manually dumping/restoring, or just
not running migrations on side branches) are slow, error-prone, and lossy.

## The solution

**Give each worktree its own database, cloned from a full snapshot of your real local data.**

```mermaid
flowchart LR
    base["acme_development<br/>(base — your live dev DB)"]
    snapshot["acme_snapshot<br/>(idle full snapshot)"]
    wt1["acme_dev_feature_x"]
    wt2["acme_dev_bugfix_y"]
    backups["acme_development_bak_*<br/>(promote safety backups)"]

    base -- "refresh (pg_dump | pg_restore)" --> snapshot
    snapshot -- "create (CREATE DATABASE … TEMPLATE)" --> wt1
    snapshot -- "create (CREATE DATABASE … TEMPLATE)" --> wt2
    wt1 -- "promote (backs up base first)" --> base
    base -. "backup before promote" .-> backups
```

Four kinds of database, all on your one local Postgres server:

| Node | Name | Role |
|---|---|---|
| **base** | `acme_development` | Your authoritative, live dev DB. The source of truth for data. |
| **snapshot** | `acme_snapshot` | An **idle, point-in-time snapshot** of base. Nothing runs against it; it exists purely to be cloned. |
| **worktree** | `acme_dev_<branch-slug>` | A per-worktree clone. Each branch migrates this freely without touching anyone else. |
| **backup** | `acme_development_bak_<timestamp>` | A safety copy of base taken automatically before a `promote`. |

### Why a snapshot DB instead of branching straight off base?

Worktree DBs are created with `CREATE DATABASE <name> TEMPLATE acme_snapshot`.
`CREATE … TEMPLATE` is a near-instant, filesystem-level copy — but Postgres **requires
the template to have zero active connections**. Your running dev server is always
connected to `base`, so templating directly off `base` would force you to kill your dev
stack every time you spin up a worktree.

The snapshot DB decouples that: it's a quiet copy with no live connections, so cloning from it
is fast and never disrupts your running app. The snapshot is rebuilt from base only when needed
(see auto-refresh below), via a live-safe `pg_dump | pg_restore` that doesn't lock base.

### Why full clones instead of seed data?

The seed script only produces a thin slice of data. Real feature work needs the full
local dataset you've accumulated. The snapshot is a complete copy of base (schema **and** rows
**and** migration history), so a freshly created worktree DB starts from exactly the data
you already have — not an empty shell.

---

## Running it

From the repo root (the root `dotenv` makes `DATABASE_URL` available):

```bash
pnpm worktree:ui
```

Then open **http://localhost:3015**.

Run it **once, from your primary checkout**. A single instance sees every worktree
(`git worktree list`) and every database on the local Postgres server — there's no need
(and it's not designed) to run one per worktree.

> **Security:** the dev server binds to `127.0.0.1` only and the API routes have **no
> auth** — they shell out to git and Postgres on your machine. Never expose this port
> beyond localhost.

---

## What the UI shows

- **Topology canvas** (React Flow): base, snapshot, per-worktree clones, and backups, with
  the derive (snapshot / clone / backup) and promote flows drawn between them. By default
  only worktrees that have their own DB are shown; a toggle reveals all worktrees.
- **Dashboard table:** every linked worktree with its branch, last commit, divergence
  from `main`, uncommitted-change count, DB status, and promote-safety — sorted by most
  recent commit.
- **Detail panel:** select any node to see its full connection string (copyable), size,
  active connections, provenance ("cloned from snapshot 2h ago"), migration status, and the
  actions available for that node.
- **Activity log:** live, streamed output of whatever CLI command an action is running.

### Status indicators

- **Connection count** — a muted number of active Postgres connections to that DB.
- **Status dot** — for base/snapshot: green = up, amber = snapshot out of sync with base,
  red = down. For worktrees: green = database exists, muted/grey = no database yet.
- **Promote safety** — per-worktree: safe only when the worktree's applied migrations all
  exist on the **main checkout** and it has no pending (on-disk but unapplied) migrations.

---

## Actions

The detail panel drives the existing CLI. Commands are spawned from the **primary
checkout** (which has `node_modules` + `.env`) and target the selected worktree via
`--worktree <path>`, with output streamed live into the Activity log over SSE.

| Action | CLI | Notes |
|---|---|---|
| Refresh snapshot from base | `worktree:db:refresh` | Rebuilds snapshot via `pg_dump \| pg_restore`. |
| Create / re-clone | `worktree:db:create` | `CREATE DATABASE … TEMPLATE snapshot`; re-clone is type-to-confirm. |
| Ensure (idempotent) | `worktree:db:ensure` | Clones from snapshot only if missing, else just re-points `.env`; never drops data. Used by automated worktree setup (`.cursor/setup-worktree.sh`). |
| Promote | `worktree:db:promote --yes` | Replaces base **and** snapshot with this branch's DB; backs base up first. |
| Drop | `worktree:db:drop` | Drops `acme_dev_<slug>` (uses `WITH (FORCE)`). |

**Snapshot auto-sync.** `create`/`ensure` check whether the snapshot has drifted from base in
either direction (by diffing their `_prisma_migrations`) and refresh it first if so —
you never clone from a stale snapshot.

**Promote guard.** Promote is refused when the worktree DB has migrations that aren't on
the **main checkout** (would record un-merged history into base), or pending migrations
not yet applied. The exact same guard runs in the CLI, so the UI can't be used to bypass
it.

---

## How it works

### Stateless by design

The app stores **nothing**. Every render is derived live from two sources of truth:

- **Git:** `git worktree list --porcelain` (worktrees, branches, detached/prunable state),
  plus per-worktree `git show`/`rev-list`/`status` for last commit, divergence from
  `main`, and dirty-file count.
- **Postgres catalogs:** `pg_database` (existence, size), `pg_stat_activity` (connection
  counts), and `shobj_description` (the provenance comment, below).

Provenance — "cloned from snapshot", "refreshed 6m ago", "promoted from …" — is stored by
the CLI as a small **JSON `COMMENT ON DATABASE`** and read back via `shobj_description()`.
That's why there's no datastore and no migrations *for the tool itself*: the databases
describe themselves.

### Migration status

For each worktree the app compares three things:

1. the worktree's committed migration folders on disk (`packages/database/prisma/schema/migrations`),
2. the migrations actually applied in its DB (`_prisma_migrations`), and
3. the **main checkout's** on-disk migrations.

From those it derives `in sync` / `pending` (on disk, not applied) / `ahead` (applied,
not on main) and the resulting promote-safety. This logic lives in the shared
`@pg-worktrees/core/worktree-migrations` module so the UI and CLI can never disagree.

### Naming contract

Database names are never guessed independently. Both the CLI and the UI import
`@pg-worktrees/core/worktree-naming` (`slugifyBranch`, `devDbNameForBranch`,
`BASE_DB`, `SNAPSHOT_DB`, backup naming, slug-collision detection), so the name the UI
displays is always the name the CLI actually creates.

### Request flow

```
Browser ── GET  /api/topology ──► buildTopology()  ── git + pg ─► TopologyGraph (JSON)
Browser ── POST /api/actions  ──► runAction()      ── spawn pnpm worktree:db:* ─► SSE stream
Browser ── POST /api/reveal   ──► open worktree path in the OS file manager (path-validated)
Browser ── POST /api/prune    ──► git worktree prune
```

Action streaming uses an `AbortSignal`: if the client disconnects mid-action, the spawned
process **tree** is killed (it's started detached so the whole group can be signalled),
so a long `promote`/`refresh` never keeps running unattended.

### Postgres tooling via Docker

The CLI doesn't require a host install of `psql`/`pg_dump`. It runs them inside an
ephemeral `postgres:16` container that reaches the host DB via `host.docker.internal`,
so it works regardless of your local Postgres setup or compose project. Connection
details (host/port/user/password) come from `DATABASE_URL`.

---

## Project structure

```
apps/worktree-ui/
├─ app/
│  ├─ page.tsx                 # renders <TopologyView/>
│  ├─ layout.tsx               # document metadata + globals
│  └─ api/
│     ├─ topology/route.ts     # GET  → buildTopology()
│     ├─ actions/route.ts      # POST → runAction() as SSE
│     ├─ reveal/route.ts       # POST → open path in file manager
│     └─ prune/route.ts        # POST → git worktree prune
├─ lib/
│  ├─ topology.ts              # assembles the TopologyGraph from git + pg
│  ├─ git.ts                   # worktree list + per-worktree git signals
│  ├─ pg.ts                    # catalog queries + connection-string builder
│  ├─ migrations.ts            # migration status (wraps shared assess logic)
│  ├─ actions.ts               # spawns the CLI, streams events, handles abort
│  └─ types.ts / action-types.ts / constants.ts
└─ components/
   ├─ topology-view.tsx        # top-level layout (canvas + table + detail)
   ├─ topology-canvas.tsx      # React Flow diagram
   ├─ nodes/*                  # base / snapshot / worktree / backups / summary nodes
   ├─ detail-panel.tsx         # per-node info + actions
   ├─ dashboard-table.tsx      # worktree table
   ├─ activity-log.tsx         # streamed CLI output
   └─ status-pill.tsx          # status dots, connection counts, promote pills
```

Shared logic lives in `@pg-worktrees/core`:

- `src/worktree-db.ts` — the CLI that actually mutates databases.
- `src/worktree-naming.ts` — naming constants/helpers (+ tests).
- `src/worktree-migrations.ts` — migration assessment + drift logic (+ tests).

---

## Configuration

Read from the environment (the CLI honours overrides):

| Var | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | — | Connection details for the local Postgres (required). |
| `BASE_DB` | `acme_development` | Source DB for snapshot. |
| `PG_IMAGE` | `postgres:16` | Client image used by the CLI for psql/pg_dump. |

If you still have a `acme_golden` database from before the rename, run
`ALTER DATABASE acme_golden RENAME TO acme_snapshot;`.

---

## Stack

Next.js 16 (App Router), React 19, `@xyflow/react`, `pg`, Tailwind v4. A standalone basic
Tailwind theme — it intentionally ships its own tokens rather than a shared UI package,
since this is a separate tool with its own PlanetScale-inspired look.
