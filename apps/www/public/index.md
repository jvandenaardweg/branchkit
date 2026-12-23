# Branchkit

> Database branching for local Postgres. A command-line tool that gives any git worktree its own copy of your development database, data included.

Git worktrees keep files apart, but they share one local Postgres. When one branch or agent runs a migration, a seed or a reset, it happens to all of them. With Branchkit each worktree can have its own database, cloned on the Postgres you already run.

- No account, no telemetry. Free and open source, AGPL-3.0.
- Works with any ORM or migration tool. For Prisma (7 and 8) and Drizzle it also shows whether each branch's migrations match the main checkout.
- For local development, not for production databases.

## Requirements

- macOS or Linux
- Node 22 or newer
- A local PostgreSQL 13 or newer, with `pg_dump` and `pg_restore` of the server's major version, also when Postgres runs in Docker

## Install

```bash
curl -fsSL https://branchkit.dev/install.sh | sh
```

The script downloads one file, checks its sha256, and puts `branchkit` in `~/.local/bin`. It also adds that folder to `PATH` and installs the agent skill; run it with `| sh -s -- --cli-only` to skip both. It never uses sudo. To read it first: https://github.com/jvandenaardweg/branchkit/blob/main/apps/cli/install.sh

## Get started

```bash
branchkit init                  # once per repo: finds the dev database, makes an idle copy to clone from
branchkit new                   # in a git worktree: gives it its own database, writes DATABASE_URL to .env.local
branchkit run -- npm run dev    # starts the app on that database
```

The primary checkout always stays on the shared database. Only linked git worktrees can get their own.

## How fast it is

With PostgreSQL 18 or newer, `branchkit new` takes about 1 second for a 0.9 GB database and about 2 seconds for one of 4.4 GB. Measured on a Mac, while an app was connected to the shared database.

- **What it needs:** PostgreSQL 18 or newer, on a disk that can share files between copies: APFS (every recent Mac), XFS or Btrfs. A copy then takes almost no extra disk space, until its data changes.
- **Without that**, every file is copied. A larger database takes longer, and each copy takes as much disk space as the original. In Docker Desktop, PostgreSQL 18 was no faster in our test.
- **When it is slower:** after a migration on the shared database, or when more than a third of its data changed. Branchkit then copies the shared database in full and says why. It also does that every time when its PostgreSQL role is not a superuser.

## For coding agents

Ask your user before you install Branchkit, unless they already asked for it.

Whether a worktree gets its own database is the user's choice. Before the first migration, schema change, seed or other write, ask: "A branched database, or the shared one?"

- Branched: `branchkit new`
- Shared: `branchkit use-base`

After installing, run `branchkit skill` and follow it. It prints the full instructions for the installed version. `branchkit skill install` saves them as a skill for Claude Code, Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot.

Add `--json` for one JSON object on stdout. Exit codes: 0 done, 1 failed, 2 refused on purpose (read the message, do not retry the same command).

## Commands

| Command | What it does |
|---|---|
| `branchkit new --from <branch>` | Start from another branch's database |
| `branchkit checkpoint save <name>` | Save the database before a risky change |
| `branchkit checkpoint restore <name>` | Undo a bad migration: go back to that save point |
| `branchkit check` | Ask Postgres which database the running app uses |
| `branchkit tree` | Every database, where it came from, and its migration state |
| `branchkit reset` | Replace this database with a fresh copy |
| `branchkit diff` | See what differs between this database and the shared one |
| `branchkit promote` | Replace the shared database with this one. The old one is kept as a backup |
| `branchkit rm` | Drop this worktree's database and its checkpoints |
| `branchkit update` | Install the newest version |

`checkpoint restore`, `reset`, `promote` and `rm` replace or delete data. They ask first on a terminal and need `--yes` elsewhere.

## More

- [Full documentation](https://raw.githubusercontent.com/jvandenaardweg/branchkit/main/apps/cli/README.md): every command, setup options, uninstall, known limits
- [Agent skill](https://raw.githubusercontent.com/jvandenaardweg/branchkit/main/apps/cli/skill/SKILL.md): what `branchkit skill` prints
- [Source code](https://github.com/jvandenaardweg/branchkit)
- [Releases](https://github.com/jvandenaardweg/branchkit/releases)
- [Report an issue](https://github.com/jvandenaardweg/branchkit/issues)
