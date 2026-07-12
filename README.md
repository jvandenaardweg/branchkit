# Branchkit

**Git-style database branching for local Postgres.** Every git worktree gets its own
database — a near-instant clone _with your real data_ from an idle snapshot of your base dev
DB — so parallel branches and AI agents never stomp each other's schema, migrations, or seed
data.

**Your ORM owns migrations.** Branchkit never diffs schemas or generates DDL. It branches
_data_ and guards merge-back against your migration history — the migration files in git stay
the single source of truth.

> It manages **databases, not worktrees**. Git worktrees/branches are just how database
> branches get named and discovered; the tool never creates or removes worktrees.

---

## The problem

You run a few git worktrees at once — a feature branch, a hotfix, a couple of AI agents — all
pointing at the **same** local Postgres. Then:

- One branch runs `prisma migrate dev`, mutating the shared schema and the
  `_prisma_migrations` history every other worktree depends on.
- Switch back to another branch and Prisma flags the mismatch as **drift** — and the only way
  forward it offers is to **reset the database**, wiping the local data and seed you built by
  hand.
- A half-applied migration leaves two branches stuck.

You branch code in a second. Your database shouldn't be the one shared blob every branch
fights over.

---

## What it does

- **A database per worktree** — start a branch, get a fresh clone of your base data, isolated
  from every other branch.
- **Wired up automatically** — the clone's connection string is written into that worktree's
  `.env.local`, so your app just runs.
- **Merge back safely** — `promote` pushes a branch's data onto base, but only when its
  migrations line up with your main checkout, and after an automatic backup.
- **No new infrastructure** — runs on the plain Postgres already on your machine. No cloud, no
  billing, no thin-clone storage layer.

---

## Install

Branchkit ships for **macOS** (Apple Silicon + Intel) and **Linux** (x64).

1. Download from [Releases](https://github.com/jvandenaardweg/pg-worktrees/releases/latest):
   the `…-arm64.dmg` (Apple Silicon) or `…-x64.dmg` (Intel mac), or the `…-x64.AppImage`
   on Linux.
2. macOS: drag **Branchkit** into Applications and launch it. Linux: make the
   AppImage executable (`chmod +x`) and run it.

Updates are delivered **in the app** — it checks GitHub Releases in the background, shows a
banner when a new version is available, and (with automatic updates on, the default)
installs it the next time you quit. No re-downloading.

You'll also need a **local PostgreSQL server (13+)** with a role that can `CREATE DATABASE`,
and a repo to develop in — Prisma and Drizzle projects get full migration guarding; any other
repo works with guarding off.

---

## First-run setup

On first launch, fill in three fields:

- **Project name** — pre-filled from your repo folder.
- **Repository** — your repo's root (must be a git repo).
- **Connection string** — a `postgres://…` URL whose database is your **base** dev DB; stored
  encrypted in your OS keychain.

Everything else is derived and previewed live: the snapshot/branch/backup names,
the migration adapter (Prisma, Drizzle, or none — auto-detected), and the `.env.local`
wiring. Hit **Create** and watch
your first snapshot build in the topology graph. From there you can:

- **Branch a database** for any worktree, from the graph or the menu-bar tray.
- **Promote** a branch back onto base once its migrations match main.
- **Monitor everything** — each base/snapshot/branch/backup is a node showing size,
  connections, migration status, and promote-safety, mirrored by a green/amber/red tray dot.

---

## How it works

### The database roles

All roles live on one local Postgres server; names derive from your base DB (examples use
`example_development`):

| Role | Name pattern | Purpose |
|---|---|---|
| **base** | `example_development` | Authoritative live dev DB. Only promote/restore replace it, always after a backup. |
| **snapshot** | `example_snapshot` | Idle copy of base; exists only to be cloned. |
| **worktree clone** | `example_dev_<branch-slug>` | One live database per worktree. |
| **backup** | `example_development_bak_<timestamp>` | Auto-taken before every promote/restore. |
| **shadow** _(opt-in)_ | `example_dev_<slug>_shadow` | Per-branch shadow DB for `prisma migrate dev`. |

Branch names are slugified and truncated to Postgres's 63-char limit; slug collisions are
detected, not silently overwritten.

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

- **Cloning is a template copy** — `CREATE DATABASE … TEMPLATE snapshot`, near-instant (truly
  instant on copy-on-write filesystems like APFS/ZFS/Btrfs), not a `pg_dump`/`pg_restore` per
  branch.
- **Why the snapshot, not base?** `TEMPLATE` needs a template with **zero connections**. Your
  dev server is always attached to base, so the snapshot is kept idle for exactly this — and
  refreshed from base before each clone if it's drifted.
- **Provenance lives in the databases** — a JSON `COMMENT ON DATABASE` per DB. No datastore,
  no migrations for the tool itself; the graph is derived live from git and Postgres.

---

## Your migrations stay the source of truth

Branchkit **never diffs schemas or writes DDL** — all schema movement is a wholesale
`pg_dump | pg_restore` or a template copy, and it never runs `prisma migrate` or
`drizzle-kit migrate` for you.

Instead, merge-back is gated by your migration history. Before a promote, the branch's applied
migrations are compared to your **primary checkout's** on-disk migrations, and promote is
refused if the branch is:

- **ahead** — has migrations main doesn't (unmerged work),
- **behind** — is missing migrations main already has, or
- **pending** — has migrations on disk not yet applied.

So a promote can never rewrite schema your migration history doesn't describe — and a backup
is taken first, so it's reversible. (With the `none` adapter, drift can't be checked, so
promote proceeds with a "schema safety unverified" warning.)

---

## Why not just…

| Capability | Cloud branching services | Schema-snapshot local tools | **Branchkit** |
|---|---|---|---|
| Instant branch **with real data** | ✓ copy-on-write | ⚠️ schema-only or empty | ✓ template clone of real data |
| Parallel live DBs, one per worktree | ✓ per-branch endpoint | ⚠️ one working DB reset in place | ✓ a live DB per worktree, at once |
| ORM-owned migrations, no invented DDL | ⚠️ often diff-and-generate | ✗ schema-diff / DDL-gen | ✓ migration history is authoritative |
| Guarded merge-back (promote) | ✗ refused or unguarded | ✗ one-way only | ✓ drift-guarded + backup, reversible |
| Plain local Postgres, no special infra | ✗ account + managed service | ⚠️ storage/container layer | ✓ native `CREATE DATABASE`, no Docker |
| Zero-click via agent/worktree hooks | ⚠️ CI per-PR, not local | ✗ manual CLI | ✓ self-provisions on worktree create/remove |

Legend: ✓ full · ⚠️ partial · ✗ none.

---

## Command-line tool

Install the bundled **`branchkit`** CLI from **Settings → "Install command-line tool"** —
Docker-free, and shares the app's exact naming and safety logic:

```bash
branchkit ensure  --worktree <path>   # clone the branch DB if missing + write .env.local
branchkit status                      # this branch's DB + migration drift (same verdict as the app)
branchkit list [--json]               # list branch databases with provenance
branchkit create | drop | promote     # re-clone / drop / promote this branch's DB (guarded, confirmed)
branchkit refresh                     # rebuild the snapshot from base
branchkit backup [list|drop|restore]  # manage timestamped backups of base
branchkit orphans | sweep             # find / drop clone DBs whose worktree is gone
branchkit removed --worktree <path>   # worktree gone: auto-drop (opt-in) or mark for sweep
branchkit hook <claude|codex|cursor|conductor>   # print the hook config for that tool
```

Every command has `--help` and `--json`; destructive ones confirm on a TTY and take
`--yes` for scripts. Long operations show a live checklist with byte-level progress.
Connection resolves from `--url` → `$DATABASE_URL` → your primary checkout's `.env`.

---

## Zero-click provisioning for agents & worktrees

Wire the CLI into your tool's worktree lifecycle and every new worktree provisions its own
database and writes its own `DATABASE_URL` (plus `SHADOW_DATABASE_URL` if enabled); deleted
worktrees can auto-drop their databases. Never copy a connection string again.

- **Claude Code** — `WorktreeCreate`/`WorktreeRemove` hooks in `.claude/settings.json`.
  Auto-detected and merged.
- **Cursor** — an `ensure` setup step in `.cursor/worktrees.json`. Auto-detected and merged
  (no removal hook).
- **OpenAI Codex** — a `SessionStart` hook in `.codex/hooks.json`. Auto-detected and merged
  (no removal hook; Codex's own app-managed detached-HEAD worktrees are skipped, and Codex
  asks you to trust the hook once via `/hooks`).
- **Conductor** — a `.conductor/settings.toml` snippet the app prints for you to paste.

The app can also poll for new/removed worktrees as a backstop. Everything automatic
(`autoEnsure`, `autoDrop`, `shadowDb`) is **off by default**.

---

## Scope & limitations

- **Local development only** — not for production; trusts your machine.
- **macOS and Linux (x64) only** — no Windows build. On Linux, launch-at-login and the
  menu-bar count are unavailable; the tray degrades gracefully where no status area exists.
- **Prisma or Drizzle** — migration guarding supports Prisma and Drizzle (`drizzle-kit`)
  adapters, or a `none` mode; no other ORM adapter yet. Your Prisma datasource /
  `drizzle.config.ts` must read the connection from env (e.g. `process.env.DATABASE_URL`) —
  a hardcoded URL bypasses the per-worktree connection the tool injects.
- **PostgreSQL 13+** (collation repair needs 15+); clones need an idle, connection-free
  template.
- **One active project** is live-polled at a time.

---

## Development

Building from source and the repo layout live in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Copyright © 2026 Jordy van den Aardweg.

The source code is licensed under the **GNU Affero General Public License v3.0 or later**
([AGPL-3.0-or-later](LICENSE)). You may use, modify, and redistribute it — including
commercially — but any distributed or network-served derivative must also be released
under the AGPL and make its complete source available.

The **Branchkit** name, logo, and branding are **not** covered by that license. See
[TRADEMARK.md](TRADEMARK.md) — in short, forks must ship under a different name.
