<div align="center">

<img src="apps/desktop/build/icon.png" alt="Branchkit" width="96" height="96">

# Branchkit

**Git-style database branching for your local Postgres, made for working with AI agents.**

[![Latest release](https://img.shields.io/github/v/release/jvandenaardweg/branchkit)](https://github.com/jvandenaardweg/branchkit/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/jvandenaardweg/branchkit/total)](https://github.com/jvandenaardweg/branchkit/releases)
[![License](https://img.shields.io/github/license/jvandenaardweg/branchkit)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-blue)

[Install](#install) • [Commands](apps/cli/README.md) • [Report an issue](https://github.com/jvandenaardweg/branchkit/issues) • [Contributing](CONTRIBUTING.md)

</div>

You branch your code with git — Branchkit branches your database to match. Every
worktree can get a near-instant clone of your base dev DB, _real data included_, isolated
from every other branch and every AI agent running beside it.

**Migrations stay your ORM's job.** Branchkit never diffs schemas or generates DDL: it
branches _data_, and shows how each branch's applied migrations compare with the
migration files in git, the only source of truth.

Works with **[Prisma](#migrations) · [Drizzle](#migrations) · any other stack** (branching without migration status).

## The problem

Parallel AI coding agents made a daily problem out of an old annoyance: Claude Code,
Cursor, and Codex give every agent its own worktree — and every worktree still points
at the **same** local Postgres. The same goes for your own feature branch and hotfix.

- One branch runs its Prisma or Drizzle migrations, and the shared schema and migration
  history change for everyone.
- Another branch then no longer matches the database. Prisma 7 reports **drift** and wants
  a **reset**, which wipes the local data you built by hand. Prisma 8 has no reset, but
  won't migrate until the other branch's changes are undone, with the data in them.
- A half-applied migration strands every branch at once.

Code branches in a second. Your database shouldn't be the one blob every branch fights
over.

## Install

```bash
curl -fsSL https://branchkit.dev/install.sh | sh
```

You need macOS or Linux, Node 22+, a local PostgreSQL server (13+) with a role that can
`CREATE DATABASE`, and the
[`pg_dump`/`pg_restore` of that server's version](apps/cli/README.md#pg_dump-and-pg_restore),
also when Postgres runs in Docker. The script also installs the
[agent skill](#use-it-with-your-ai-agent) and adds `~/.local/bin` to your `PATH`; for the CLI
alone, end the line with `| sh -s -- --cli-only`.

`branchkit update` installs a new version. To remove Branchkit, see
[Uninstall](apps/cli/README.md#uninstall).

## Quick start

```bash
branchkit init                          # once per repo: find the base database, build the snapshot
git worktree add ../shop-checkout -b feature/checkout
cd ../shop-checkout
branchkit new                           # this worktree's own database, wired into its env file
branchkit run -- npm run dev            # run your app, or any command, on it
branchkit checkpoint save before-seed   # a save point
branchkit checkpoint restore before-seed
branchkit                               # see every database and act on it
branchkit rm                            # drop the database when you are done
```

`branchkit` shows what exists and where each database came from:

```text
shop  ·  localhost:5432  ·  PostgreSQL 18  ·  5 databases, 1 checkpoint  ·  2.4 GB

● shop_development                 412 MB  base · main · ~/code/shop
└─ ◌ shop_snapshot                 412 MB  snapshot · refreshed 2h ago
   └─ ● shop_dev_feature_checkout  428 MB  feature/checkout · ~/code/shop-checkout  ✓ in sync         ← here
      ├─ ◆ before_seed             428 MB  checkpoint · 14m ago
      └─ ● shop_dev_hotfix         428 MB  hotfix · ~/code/shop-hotfix              ▲ 1 not on main
```

- **A database per worktree, when you want one.** Nothing is created until you say so, and
  a worktree can stay on the shared database with `branchkit use-base`.
- **Wired up for you.** `new` writes the connection string into the worktree's env file.
- **Checkpoints and forks.** Roll a database back, or start from another branch's data with
  `branchkit new --from <branch>`.
- **Proof.** `branchkit check` asks Postgres which database your running app really uses.
- **No new infrastructure.** It runs on the Postgres already on your machine: no cloud, no
  account, no Docker.

Every command and option is in the [CLI reference](apps/cli/README.md).

## Use it with your AI agent

`branchkit skill install` teaches Claude Code, Codex, OpenCode, Grok Build, Antigravity and
GitHub Copilot how to use Branchkit. When a task turns out to need a migration, a schema
change or a write to the database, the agent asks you one question first: a branched
database, or the shared one? It then works on the database you chose, saves a checkpoint
before risky changes, and can roll back.

Agents can read the output of the commands as JSON with `--json`. `branchkit run` refuses to
start off a terminal while a worktree has no answer to that question yet, so an agent that
skipped it is stopped before it reaches your shared data.

Or hand the whole setup to your agent:

```text
Install the branchkit CLI with
`curl -fsSL https://branchkit.dev/install.sh | sh`,
then run `branchkit skill` and follow it whenever work touches the database.
```

## How it works

### The database roles

All roles live on one local Postgres server; names derive from your base DB (examples
use `example_development`):

| Role | Name pattern | Purpose |
|---|---|---|
| **base** | `example_development` | Authoritative live dev DB. Only restoring a backup, or a promote in the desktop app, replaces it. |
| **snapshot** | `example_snapshot` | Idle copy of base; exists only to be cloned. |
| **worktree clone** | `example_dev_<branch-slug>` | The worktree's own live database. |
| **backup** | `example_development_bak_<timestamp>` | Safety copy of base. |
| **checkpoint** | `ckpt_<database>_<name>` | A save point of a worktree clone. |

Branch names are slugified and truncated to Postgres's 63-char limit; slug collisions
are detected, not silently overwritten.

### The idle-snapshot template clone

```mermaid
flowchart LR
    base["base<br/>live dev DB"]
    snap["snapshot<br/>idle · zero connections"]

    subgraph worktrees [branch databases]
        direction TB
        c1["example_dev_feature"]
        c2["example_dev_hotfix"]
        c3["example_dev_…"]
    end

    base -- "changed rows only<br/>(base stays in use)" --> snap
    snap == "CREATE DATABASE … TEMPLATE snapshot<br/>(near-instant clone)" ==> c1
    snap ==> c2
    snap ==> c3
```

- **Cloning is a template copy** — `CREATE DATABASE … TEMPLATE snapshot`, near-instant
  (truly instant on copy-on-write filesystems like APFS/ZFS/Btrfs), not a
  `pg_dump`/`pg_restore` per branch.
- **Why the snapshot, not base?** `TEMPLATE` needs a template with **zero connections**.
  Your dev server is always attached to base, so the snapshot is kept idle for exactly
  this. `new` and `reset` first copy the rows that changed in base into it, or everything
  when they can't, for example after a migration.
- **Provenance lives in the databases** — a JSON `COMMENT ON DATABASE` per DB. No
  datastore, no migrations for the tool itself; what you see is read live from git and
  Postgres.

## Migrations

Branchkit **never diffs schemas or writes DDL**, and it never runs your ORM's migrations
for you. Prisma (7 and 8, also a project that is moving between them) and Drizzle are
detected automatically: `branchkit tree` then shows for each branch database whether its
migrations are in sync with your primary checkout, ahead of it, behind it, or not applied
yet. Any other stack gets branching without that status.

> **Note:** your Prisma datasource / `drizzle.config.ts` must read the connection from
> env (e.g. `process.env.DATABASE_URL`). A hardcoded URL bypasses the connection
> Branchkit sets.

## Desktop app (beta)

There is also a desktop app for macOS and Linux, with a window and a menu-bar icon that show
every project and branch. It is in beta and has no download yet. You don't need it to use
Branchkit: the CLI is the main way to work, also for your agents. The app can do a few things
the CLI can't yet, such as promoting a branch's data back to base. See
[apps/desktop](apps/desktop/README.md).

## Why not just…

| Capability | Cloud branching (Neon, Supabase, PlanetScale) | Local schema-snapshot tools | **Branchkit** |
|---|---|---|---|
| Instant branch **with real data** | ✓ copy-on-write | ⚠️ schema-only or empty | ✓ template clone of real data |
| Parallel live DBs, one per worktree | ✓ per-branch endpoint | ⚠️ one working DB reset in place | ✓ a live DB per worktree, at once |
| ORM-owned migrations, no invented DDL | ⚠️ often diff-and-generate | ✗ schema-diff / DDL-gen | ✓ your ORM's migrations stay in charge |
| Plain local Postgres, no special infra | ✗ account + managed service | ⚠️ storage/container layer | ✓ native `CREATE DATABASE`, no Docker |

Legend: ✓ full · ⚠️ partial · ✗ none. Spot an inaccuracy? Please
[open an issue](https://github.com/jvandenaardweg/branchkit/issues).

## Scope & limitations

- **Local development only** — not for production; trusts your machine.
- **macOS and Linux only.**
- **PostgreSQL 13+.** Clones need an idle, connection-free template, which is what the
  snapshot is for.
- **Built around git worktrees.** The primary checkout always works on the base database.

The [CLI reference](apps/cli/README.md#known-limits) has the full list.

## Development

Building from source and the repo layout live in [CONTRIBUTING.md](CONTRIBUTING.md).
Bugs and feature requests go through
[GitHub issues](https://github.com/jvandenaardweg/branchkit/issues). Report a security
problem [in private](SECURITY.md).

## License

Copyright © 2026 Jordy van den Aardweg.

The source code is licensed under the **GNU Affero General Public License v3.0 or later**
([AGPL-3.0-or-later](LICENSE)). You may use, modify, and redistribute it — including
commercially — but any distributed or network-served derivative must also be released
under the AGPL and make its complete source available.

The CLI you install is one file. It names the version's source at its start and has the
licenses of the packages in it at its end.

The **Branchkit** name, logo, and branding are **not** covered by that license. See
[TRADEMARK.md](TRADEMARK.md) — in short, forks must ship under a different name.
