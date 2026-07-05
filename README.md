# pg-worktrees

**Git-style database branching for local Postgres.** Every git worktree/branch gets its
own database — a near-instant clone _with your real data_ from an idle snapshot of your
base dev DB — so parallel branches (and parallel AI agents) never stomp each other's
schema, migration history, or seed data.

**Your ORM's migration files stay the source of truth.** pg-worktrees never diffs schemas
and never generates its own DDL — and it refuses to merge a branch back onto base unless
that branch's migrations line up with your main checkout. Database branching that respects
the migration history you already have.

> **It manages databases, not worktrees.** The name says "worktrees," but the product is
> database branching. Git worktrees/branches are only how database branches get named and
> discovered — the tool never creates or deletes worktrees. (The sole exception is the
> Claude Code create hook, `claude-create`, which stands in for git's own worktree
> creation and so runs `git worktree add` itself before provisioning the DB.)

**Jump to:** [The problem](#the-problem) · [What it does](#what-it-does) ·
[Install](#install) · [First-run setup](#first-run-setup) · [How it works](#how-it-works) ·
[Migrations & safety](#your-migrations-stay-the-source-of-truth) ·
[Why not just…](#why-not-just) · [Command-line tool](#command-line-tool) ·
[Zero-click hooks](#zero-click-provisioning-for-agents--worktrees) ·
[Scope & limitations](#scope--limitations)

---

## The problem

You run two or three git worktrees at once — a feature branch, a hotfix, maybe a couple of
AI coding agents each on their own branch. They all point at the **same** local Postgres.

Then one branch runs `prisma migrate dev`. It mutates the shared schema and rewrites the
`_prisma_migrations` history that every other worktree depends on. Now the hotfix branch
sees columns that don't exist in its code. An agent runs `migrate reset` to unwedge itself
and wipes the seed data you spent an afternoon building. A half-applied migration leaves
two branches stuck.

You branch code in a second. Why is the database still a single shared mutable blob that
every branch fights over?

---

## What it does

Give each worktree its **own** database. When you start work on a branch, pg-worktrees
clones a fresh database for it — a near-instant, filesystem-level copy of an idle snapshot
of your base dev DB — and writes that database's connection string straight into the
worktree's `.env.local`. Your app on that branch just runs, against real data, isolated
from every other branch.

When a branch is ready, you can **promote** it: push its database contents back onto base
(and re-snapshot), guarded so it can only happen when the branch's migrations line up with
your main checkout, and with an automatic backup taken first so it's reversible.

Everything runs on the **plain Postgres already on your machine** — no cloud account, no
billing, and no separate thin-clone storage layer.

---

## Install

pg-worktrees is a **macOS** app.

1. Download the latest `.dmg` from the
   [Releases page](https://github.com/pg-worktrees/pg-worktrees/releases/latest) —
   `…-arm64.dmg` for Apple Silicon, `…-x64.dmg` for Intel.
2. Open it and drag **pg-worktrees** into your Applications folder.
3. Launch it. New versions update in place from then on.

**You'll also need:** a local PostgreSQL server (13 or newer) with a role that can
`CREATE DATABASE`, and a repository you develop in — a Prisma project gets full
migration-safety guarding, and any other repo works with guarding turned off.

---

## First-run setup

On first launch, pg-worktrees asks for just three things:

1. **Project name** — anything; it pre-fills from your repo folder.
2. **Repository** — pick your repo's root folder (it must be a git repo).
3. **Connection string** — a `postgres://…` URL for your local server whose database is your
   **base** dev DB, e.g. `postgres://postgres:postgres@localhost:5432/myapp_development`.
   It's stored encrypted in your OS keychain.

Everything else is derived for you and shown in a live "You'll get" preview: the
snapshot / branch / backup names, whether migrations are guarded with Prisma (auto-detected
from your repo or the base DB) or left off, and the `.env.local` wiring. A connection check
flags an unreachable server or a role that can't create databases before you continue.

Hit **Create** and pg-worktrees builds your first snapshot — you watch it happen live in the
topology graph. From there:

- **Branch a database** for any worktree, from the graph or the menu-bar tray. Its
  `DATABASE_URL` lands in that worktree's `.env.local`; your app just runs.
- **Promote** a branch back onto base once its migrations line up with your main checkout
  (a backup is taken first, so it's reversible).
- **See everything at a glance** — every base / snapshot / branch / backup database is a node
  in the graph with its size, connection count, migration status, and promote-safety. The
  menu-bar tray mirrors it, with a status dot that turns green / amber / red for the riskiest
  project so you know if a promote is safe without opening the window.

---

## How it works

### The database roles

All roles live on one local Postgres server. Every name derives from your base DB — the
examples below assume a base DB named `example_development`; in practice the app derives the
stem from whatever database your `DATABASE_URL` points at.

| Role | Name pattern | Purpose |
|---|---|---|
| **base** | `example_development` | Your authoritative live dev DB; source of truth for data. Never targeted by drop/sweep — only promote and restore replace it, and always after an automatic backup. |
| **snapshot** | `example_snapshot` | Idle point-in-time copy of base. Exists only to be cloned. |
| **worktree clone** | `example_dev_<branch-slug>` | One live database per worktree/branch. |
| **backup** | `example_development_bak_<YYYYMMDDHHMMSS>` | Safety copy of base, taken automatically before every promote/restore. |
| **shadow** _(opt-in)_ | `example_dev_<slug>_shadow` | Empty per-branch shadow DB for `prisma migrate dev`. |

Branch names are slugified (lowercased, non-alphanumeric runs collapsed to `_`, truncated
to fit Postgres's 63-char identifier limit). If two branches would slugify to the same
clone name, the tool detects the collision and surfaces it instead of silently overwriting.

### The idle-snapshot template clone

```mermaid
flowchart LR
    base["base<br/>live dev DB"]
    snap["snapshot<br/>idle · zero connections"]

    subgraph worktrees [one live DB per worktree]
        direction TB
        c1["example_dev_feature"]
        c2["example_dev_hotfix"]
        c3["example_dev_…"]
    end

    base -- "pg_dump → pg_restore<br/>(live-safe copy)" --> snap
    snap == "CREATE DATABASE … TEMPLATE snapshot<br/>(near-instant clone)" ==> c1
    snap ==> c2
    snap ==> c3
    c1 -. "promote<br/>(drift-guarded + auto-backup)" .-> base
```

Clones are made with `CREATE DATABASE "<clone>" TEMPLATE "<snapshot>"` — a near-instant
copy (and truly instant on copy-on-write filesystems like APFS/ZFS/Btrfs), not a fresh
`pg_dump`/`pg_restore` per branch.

**Why clone from the snapshot and not from base directly?** `CREATE DATABASE … TEMPLATE`
requires the template to have **zero active connections**. Your dev server is always
connected to base, so base can never be a template. The snapshot is deliberately idle — it
exists only to be cloned — so it always satisfies that requirement. Before each clone the
snapshot is refreshed if it has drifted from base.

### Provenance lives in the databases

There's no external datastore and no migrations for the tool itself. Each managed database
carries a small JSON blob in its `COMMENT ON DATABASE` (`clonedFrom`, `clonedAt`,
`snapshotAt`, `lastPromotedAt`, `shadowOf`, …), read back via `shobj_description`. The graph
you see is derived live from git and the Postgres catalogs.

---

## Your migrations stay the source of truth

This is the safety story, and it's the whole point.

**pg-worktrees never diffs two schemas and never authors schema DDL.** The SQL it issues is
essentially database-level plumbing — `CREATE DATABASE` (plain or `TEMPLATE`),
`DROP DATABASE … WITH (FORCE)`, `COMMENT ON DATABASE`, catalog `SELECT`s,
`pg_terminate_backend`, and — only for the optional base collation repair —
`REINDEX DATABASE` / `ALTER DATABASE … REFRESH COLLATION VERSION`. All schema movement is
wholesale `pg_dump | pg_restore` or a filesystem template copy. It never runs
`prisma migrate` for you — it tells you to.

Your ORM's migration files remain authoritative, and **merge-back is gated by them.**
Before a promote, the branch's applied migrations are compared against your **primary
checkout's** on-disk migrations. Promote is refused if the branch is:

- **ahead** — has migrations not present on main's disk (unmerged work), or
- **behind** — is missing migrations that main already has, or
- **pending** — has migrations on disk that aren't applied to its DB yet.

So a promote can never silently rewrite schema your migration history doesn't describe — and
because a backup is taken first, you can restore base if you change your mind. (With the
`none` migration adapter, drift can't be checked, so promote proceeds with an explicit
"schema safety unverified" warning instead of a guarantee.)

---

## Why not just…

| Capability | Cloud branching services | Schema-snapshot local tools | **pg-worktrees** |
|---|---|---|---|
| Instant branch **with real data** | ✓ copy-on-write | ⚠️ schema-only or empty | ✓ near-instant template clone of real data |
| Parallel live DBs, one per worktree | ✓ per-branch endpoint | ⚠️ often one working DB reset in place | ✓ a live DB per worktree, all at once |
| ORM-owned migrations, no invented DDL | ⚠️ many diff-and-generate DDL | ✗ schema-diff / DDL-gen | ✓ migration history is authoritative |
| Guarded merge-back (promote) | ✗ refused, or unguarded diff-apply | ✗ one-way only | ✓ drift-guarded + auto-backup, reversible |
| Plain local Postgres, no cloud/special infra | ✗ account + managed service | ⚠️ often needs a storage/container layer | ✓ native `CREATE DATABASE`, no Docker |
| Zero-click via agent/worktree hooks | ⚠️ CI branch-per-PR, not local | ✗ manual CLI | ✓ self-provisions + self-wires on worktree create/remove |

Legend: ✓ full · ⚠️ partial · ✗ none.

---

## Command-line tool

Prefer the terminal, or want to script things? Install the bundled **`pg-worktrees`** CLI
from the app — **Settings → "Install command-line tool"** drops a shim on your PATH
(`~/.local/bin/pg-worktrees`). It needs no Docker and shares the app's exact naming and
safety logic, so the two can never disagree.

```bash
pg-worktrees ensure  --worktree <path>   # idempotent: clone the branch DB if missing + write .env.local
pg-worktrees removed --worktree <path>   # worktree gone: auto-drop its DB (opt-in) or mark it for sweep
pg-worktrees list [--json]               # list branch databases with their provenance
pg-worktrees hook <claude|cursor|conductor>   # print the hook config snippet for that tool
```

It resolves the Postgres connection from `--url` → `$DATABASE_URL` → your primary checkout's
`.env`, and reads non-secret naming and policy from the app's exported config.

---

## Zero-click provisioning for agents & worktrees

If you run parallel worktrees or AI coding agents, you don't want to run even that CLI by
hand. Wire it into your tool's worktree lifecycle and every new worktree **provisions its own
database and writes its own `DATABASE_URL`** (plus `SHADOW_DATABASE_URL` if you enable
per-branch shadow DBs); deleted worktrees can auto-drop their orphaned databases. You never
copy a connection string again.

**Supported integrations:**

- **Claude Code** — `WorktreeCreate` / `WorktreeRemove` hooks in `.claude/settings.json`.
  Auto-detected and merged by the app.
- **Cursor** — a setup step in `.cursor/worktrees.json` that runs `ensure` in each new
  worktree. Auto-detected and merged by the app. (Cursor has no removal hook.)
- **Conductor** — a `.conductor/settings.toml` snippet the app can **print** for you to
  paste; not auto-detected or merged.

The app can also poll for new and removed worktrees on its own as an opt-in backstop. All
automatic behaviors are **off by default** — `autoEnsure`, `autoDrop`, and `shadowDb` — with
the exception of success notifications.

---

## Scope & limitations

Honest edges — this is an opinionated local tool, not a platform:

- **Local development only.** Not for production. It assumes one local Postgres server holding
  every role, and trusts your machine (no auth between the app and Postgres beyond your
  connection string).
- **macOS only.**
- **Prisma or nothing.** Migration guarding supports Prisma (reads `_prisma_migrations` plus
  your migrations folder) or a `none` mode that skips the guard. No other ORM adapter yet.
- **Needs PostgreSQL 13+** (for `DROP … WITH (FORCE)`); collation-version repair needs 15+.
  Branch clones require an idle, connection-free template — which is exactly what the snapshot
  is for.
- **One project is "active"** (live-polled in the graph and tray) at a time.

---

## Development

Building from source, the repo layout, and the dev-only Docker CLI are documented in
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

No license is declared yet — all rights reserved by default until one is added.
