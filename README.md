<div align="center">

<img src="apps/desktop/build/icon.png" alt="Branchkit" width="96" height="96">

# Branchkit

**Git-style database branching for your local Postgres — free, offline, no Docker.**

[![Latest release](https://img.shields.io/github/v/release/jvandenaardweg/pg-worktrees)](https://github.com/jvandenaardweg/pg-worktrees/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/jvandenaardweg/pg-worktrees/total)](https://github.com/jvandenaardweg/pg-worktrees/releases)
[![License](https://img.shields.io/github/license/jvandenaardweg/pg-worktrees)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-blue)

[Download](https://github.com/jvandenaardweg/pg-worktrees/releases/latest) • [Report an issue](https://github.com/jvandenaardweg/pg-worktrees/issues) • [Contributing](CONTRIBUTING.md)

</div>

<!-- TODO(screenshot): hero — dashboard with the topology graph + worktree table,
     captured with neutral example data. Save as .github/assets/hero-dashboard.png
     and swap this placeholder for:
     <img src=".github/assets/hero-dashboard.png" alt="Branchkit dashboard showing the database topology graph and per-worktree status table" width="800">
-->
> _[screenshot placeholder: dashboard with topology graph and worktree table]_

Every git worktree gets its own database — a near-instant clone _with your real data_
from an idle snapshot of your base dev DB — so parallel branches and AI agents never
stomp each other's schema, migrations, or seed data.

**Your ORM owns migrations.** Branchkit never diffs schemas or generates DDL. It
branches _data_ and guards merge-back against your migration history — the migration
files in git stay the single source of truth.

Works with **[Prisma](#orm-support--migration-guarding) · [Drizzle](#orm-support--migration-guarding) · any other stack** (branching without guarding).

> Branchkit manages **databases, not worktrees**. Git worktrees/branches are just how
> database branches get named and discovered; it never creates or removes worktrees.

## The problem

Git worktrees isolate your **code**. They don't isolate your **database**. A feature
branch, a hotfix, and a couple of AI agents all point at the **same** local Postgres.
Then:

- One branch runs `prisma migrate dev` or `drizzle-kit migrate`, mutating the shared
  schema and the migration history every other worktree depends on.
- Switch back to another branch and your ORM flags the mismatch as **drift** — and the
  usual way out is **resetting the database**, wiping the local data and seed you built
  by hand.
- A half-applied migration leaves two branches stuck.

Parallel AI coding agents (Claude Code, Cursor, Conductor) made this a daily problem:
each agent gets its own worktree — and then they all share one database. You branch code
in a second; your database shouldn't be the one shared blob every branch fights over.

## What you get

- [x] **A database per worktree** — start a branch, get a fresh clone of your base data,
      isolated from every other branch.
- [x] **Wired up automatically** — the clone's connection string is written into that
      worktree's `.env.local`, so your app just runs.
- [x] **Guarded merge-back** — `promote` pushes a branch's data onto base, but only when
      its migrations line up with your main checkout, and after an automatic backup.
- [x] **A real app, not a bare CLI** — a desktop app + menu-bar tray showing every
      project, every branch, and its migration/promote status at a glance.
- [x] **A Docker-free CLI** — bundled with the app, sharing its exact naming and safety
      logic.
- [x] **Zero-click provisioning** — hooks for Claude Code, Cursor, and Conductor
      provision a database the instant a worktree is created.
- [x] **No new infrastructure** — runs on the plain Postgres already on your machine.
      No cloud, no billing, no Docker, no thin-clone storage layer.

## Install

Branchkit ships for **macOS** (Apple Silicon + Intel) and **Linux** (x64).

1. Download from [Releases](https://github.com/jvandenaardweg/pg-worktrees/releases/latest):
   the `…-arm64.dmg` (Apple Silicon) or `…-x64.dmg` (Intel mac), or the `…-x64.AppImage`
   on Linux.
2. macOS: drag **Branchkit** into Applications and launch it. Linux: make the AppImage
   executable (`chmod +x`) and run it.

You'll also need a **local PostgreSQL server (13+)** with a role that can
`CREATE DATABASE`, and a repo to develop in.

Updates are delivered **in the app** — it checks GitHub Releases in the background,
shows a banner when a new version is available, and (with automatic updates on, the
default) installs it the next time you quit. No re-downloading.

## First-run setup

On first launch, fill in three fields:

- **Project name** — pre-filled from your repo folder.
- **Repository** — your repo's root (must be a git repo).
- **Connection string** — a `postgres://…` URL whose database is your **base** dev DB;
  stored encrypted in your OS keychain.

Everything else is derived and previewed live: the snapshot/branch/backup names, the
migration adapter (auto-detected), and the `.env.local` wiring.

<!-- TODO(screenshot): first-run setup — the ORM cards step with the "Detected" badge.
     .github/assets/setup-orm-cards.png already exists; verify it's current, then swap
     this placeholder for:
     <img src=".github/assets/setup-orm-cards.png" alt="First-run setup with auto-detected ORM cards" width="600">
-->
> _[screenshot placeholder: first-run setup with auto-detected ORM cards]_

Hit **Create** and watch your first snapshot build in the topology graph. From there:

- **Branch a database** for any worktree, from the graph or the menu-bar tray.
- **Promote** a branch back onto base once its migrations match main.
- **Monitor everything** — each base/snapshot/branch/backup is a node showing size,
  connections, migration status, and promote-safety, mirrored by a green/amber/red
  tray dot.

## How it works

### The database roles

All roles live on one local Postgres server; names derive from your base DB (examples
use `example_development`):

| Role | Name pattern | Purpose |
|---|---|---|
| **base** | `example_development` | Authoritative live dev DB. Only promote/restore replace it, always after a backup. |
| **snapshot** | `example_snapshot` | Idle copy of base; exists only to be cloned. |
| **worktree clone** | `example_dev_<branch-slug>` | One live database per worktree. |
| **backup** | `example_development_bak_<timestamp>` | Auto-taken before every promote/restore. |
| **shadow** _(opt-in)_ | `example_dev_<slug>_shadow` | Per-branch shadow DB for `prisma migrate dev`. |

Branch names are slugified and truncated to Postgres's 63-char limit; slug collisions
are detected, not silently overwritten.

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

- **Cloning is a template copy** — `CREATE DATABASE … TEMPLATE snapshot`, near-instant
  (truly instant on copy-on-write filesystems like APFS/ZFS/Btrfs), not a
  `pg_dump`/`pg_restore` per branch.
- **Why the snapshot, not base?** `TEMPLATE` needs a template with **zero connections**.
  Your dev server is always attached to base, so the snapshot is kept idle for exactly
  this — and refreshed from base before each clone if it's drifted.
- **Provenance lives in the databases** — a JSON `COMMENT ON DATABASE` per DB. No
  datastore, no migrations for the tool itself; the graph is derived live from git and
  Postgres.

## ORM support & migration guarding

Branchkit **never diffs schemas or writes DDL** — all schema movement is a wholesale
`pg_dump | pg_restore` or a template copy, and it never runs `prisma migrate` or
`drizzle-kit migrate` for you. Instead, merge-back is gated by your migration history:

| Stack | Database branching | Migration guarding |
|---|---|---|
| **Prisma** | ✓ | ✓ full — drift-aware promote, optional per-branch shadow DB |
| **Drizzle** (`drizzle-kit`) | ✓ | ✓ full — drift-aware promote |
| **Anything else** | ✓ | — promote proceeds with a "schema safety unverified" warning |

The adapter is auto-detected on setup and can be switched anytime in project settings.

Before a promote, the branch's applied migrations are compared to your **primary
checkout's** on-disk migrations, and promote is refused if the branch is:

- **ahead** — has migrations main doesn't (unmerged work),
- **behind** — is missing migrations main already has, or
- **pending** — has migrations on disk not yet applied.

So a promote can never rewrite schema your migration history doesn't describe — and a
backup is taken first, so it's reversible.

> **Note:** your Prisma datasource / `drizzle.config.ts` must read the connection from
> env (e.g. `process.env.DATABASE_URL`) — a hardcoded URL bypasses the per-worktree
> connection Branchkit injects.

## Command-line tool

Install the bundled **`branchkit`** CLI from **Settings → "Install command-line tool"**
— Docker-free, and sharing the app's exact naming and safety logic:

```bash
branchkit ensure  --worktree <path>   # clone the branch DB if missing + write .env.local
branchkit status                      # this branch's DB + migration drift (same verdict as the app)
branchkit list [--json]               # list branch databases with provenance
branchkit create | drop | promote     # re-clone / drop / promote this branch's DB (guarded, confirmed)
branchkit refresh                     # rebuild the snapshot from base
branchkit backup [list|drop|restore]  # manage timestamped backups of base
branchkit orphans | sweep             # find / drop clone DBs whose worktree is gone
branchkit removed --worktree <path>   # worktree gone: auto-drop (opt-in) or mark for sweep
branchkit hook <claude|cursor|conductor>   # print the hook config for that tool
```

Every command has `--help` and `--json`; destructive ones confirm on a TTY and take
`--yes` for scripts. Long operations show a live checklist with byte-level progress.
Connection resolves from `--url` → `$DATABASE_URL` → your primary checkout's `.env`.

## Zero-click provisioning for agents & worktrees

Wire the CLI into your tool's worktree lifecycle and every new worktree provisions its
own database and writes its own `DATABASE_URL` (plus `SHADOW_DATABASE_URL` if enabled);
deleted worktrees can auto-drop their databases. Never copy a connection string again.

- **Claude Code** — `WorktreeCreate`/`WorktreeRemove` hooks in `.claude/settings.json`.
  Auto-detected and merged.
- **Cursor** — an `ensure` setup step in `.cursor/worktrees.json`. Auto-detected and
  merged (no removal hook).
- **Conductor** — a `.conductor/settings.toml` snippet the app prints for you to paste.

The app can also poll for new/removed worktrees as a backstop. Everything automatic
(`autoEnsure`, `autoDrop`, `shadowDb`) is **off by default**.

## Why not just…

| Capability | Cloud branching (Neon, Supabase, PlanetScale) | Local schema-snapshot tools | **Branchkit** |
|---|---|---|---|
| Instant branch **with real data** | ✓ copy-on-write | ⚠️ schema-only or empty | ✓ template clone of real data |
| Parallel live DBs, one per worktree | ✓ per-branch endpoint | ⚠️ one working DB reset in place | ✓ a live DB per worktree, at once |
| ORM-owned migrations, no invented DDL | ⚠️ often diff-and-generate | ✗ schema-diff / DDL-gen | ✓ migration history is authoritative |
| Guarded merge-back (promote) | ✗ refused or unguarded | ✗ one-way only | ✓ drift-guarded + backup, reversible |
| Plain local Postgres, no special infra | ✗ account + managed service | ⚠️ storage/container layer | ✓ native `CREATE DATABASE`, no Docker |
| Zero-click via agent/worktree hooks | ⚠️ CI per-PR, not local | ✗ manual CLI | ✓ self-provisions on worktree create/remove |

Legend: ✓ full · ⚠️ partial · ✗ none. Spot an inaccuracy? Please
[open an issue](https://github.com/jvandenaardweg/pg-worktrees/issues).

## Scope & limitations

- **Local development only** — not for production; trusts your machine.
- **macOS and Linux (x64) only** — no Windows build. On Linux, launch-at-login and the
  menu-bar count are unavailable; the tray degrades gracefully where no status area
  exists.
- **PostgreSQL 13+** (collation repair needs 15+); clones need an idle, connection-free
  template.
- **One active project** is live-polled at a time.

## Development

Building from source and the repo layout live in [CONTRIBUTING.md](CONTRIBUTING.md).
Bugs and feature requests go through
[GitHub issues](https://github.com/jvandenaardweg/pg-worktrees/issues).

## License

Copyright © 2026 Jordy van den Aardweg.

The source code is licensed under the **GNU Affero General Public License v3.0 or later**
([AGPL-3.0-or-later](LICENSE)). You may use, modify, and redistribute it — including
commercially — but any distributed or network-served derivative must also be released
under the AGPL and make its complete source available.

The **Branchkit** name, logo, and branding are **not** covered by that license. See
[TRADEMARK.md](TRADEMARK.md) — in short, forks must ship under a different name.
