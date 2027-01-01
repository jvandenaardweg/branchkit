# Branchkit

> Free, open source database branching for your local Postgres. A command-line tool that gives any git worktree or branch its own copy of your dev database, data included.

Git worktrees keep files apart, but they share one local Postgres. When one branch or agent runs a migration, a seed or a reset, it happens to all of them. With Branchkit each worktree or branch can have its own database, cloned on the Postgres you already run.

- A CLI, because AI agents work in the terminal, just like people. Both use the same commands.
- No account, no telemetry. Free and open source, Apache-2.0.
- Works with any ORM or migration tool. For Prisma (7 and 8) and Drizzle it also shows whether each branch's migrations match the main checkout.
- For local development, not for production databases.

## Requirements

- macOS or Linux, with git
- A local Postgres 13 or newer, also when it runs in Docker

## Install

```bash
curl -fsSL https://branchkit.dev/install.sh | sh
```

The script downloads Branchkit for your system as one file, checks its sha256, and puts `branchkit` in `~/.local/bin`. It also adds that folder to `PATH` and installs the agent skill; run it with `| sh -s -- --cli-only` to skip both. It never uses sudo. To read it first: https://github.com/jvandenaardweg/branchkit/blob/main/apps/cli/install.sh

## Get started

```bash
branchkit init                  # once per repo: finds the dev database the main branch uses, makes an idle copy to clone from
branchkit new                   # in a git worktree or on a branch: gives it its own database, points its env files to it
branchkit run -- npm run dev    # starts the app on that database
```

The main branch always uses the dev database, the one that is shared. In the primary checkout, other branches use it too, until `branchkit new` gives them their own. `branchkit hook install` makes the env file follow when you switch branches; it adds a git hook to the clone, so ask your user first. Restart the app after a switch, or start it with `branchkit run`, which does that for you.

## For coding agents

Ask your user before you install Branchkit, unless they already asked for it.

Whether a worktree or branch gets its own database is the user's choice. Before the first migration, schema change, seed or other write, ask: "A branched database, or the shared one?"

- Branched: `branchkit new`
- Shared: `branchkit use-base`

When nobody can answer, take the branched one, and say so in your report.

After installing, run `branchkit skill` and follow it. It prints the full instructions for the installed version. `branchkit skill install` saves them as a skill for Claude Code, Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot.

Add `--json` for one JSON object on stdout. Exit codes: 0 done, 1 failed, 2 refused on purpose (read the message, do not retry the same command).

## Commands

| Command | What it does |
|---|---|
| `branchkit new --from <branch>` | Start from another branch's database |
| `branchkit checkpoint save <name>` | Save the database before a risky change |
| `branchkit checkpoint restore <name>` | Undo a bad migration: go back to that save point |
| `branchkit status` | Which database this checkout uses, its migrations and checkpoints, and which database the running app is really on. `--wait 30` gives an app 30 seconds to connect |
| `branchkit ls` | Every branch and its database, where it came from, and its migration state |
| `branchkit ls <word>` | Only the branches with that word in their name, description, pull request, migrations or commits |
| `branchkit describe "<text>"` | Say what this branch is for, so that your user knows it again in `branchkit ls` |
| `branchkit reset` | Replace this database with a fresh copy |
| `branchkit diff` | See what differs between this database and the dev database. In the primary checkout, name the branch: `branchkit diff <branch>` |
| `branchkit merge <branch>` | Experimental. In the primary checkout: bring only the rows that branch changed into the dev database. On the branch itself, leave out the name. `--dry-run` only shows them |
| `branchkit sync` | Experimental. On a branch: bring in what the dev database got in the meantime |
| `branchkit promote` | Replace the dev database with this one. The old one is kept as a backup |
| `branchkit undo` | Take the last merge, sync or promote back. It says which one it is |
| `branchkit rm` | Drop this worktree's or branch's database and its checkpoints |
| `branchkit protect` | Keep this database from being dropped or replaced, until `branchkit unprotect` |
| `branchkit prune` | Drop the databases of removed worktrees and deleted branches |
| `branchkit hook install` | Make the env file follow when you switch branches in the primary checkout |
| `branchkit update` | Install the newest version |
| `branchkit feedback` | Write a GitHub issue about Branchkit. Your user reads and submits it in the browser |

`checkpoint restore`, `reset`, `merge`, `sync`, `promote`, `undo`, `rm` and `prune` change, replace or delete data. They ask first on a terminal and need `--yes` elsewhere.

## Documentation

Each page is about one thing. `branchkit help <command>` has the options of one command.

- [Get started](https://branchkit.dev/docs.md): the first commands with what they print
- [AI agents](https://branchkit.dev/docs/ai-agents.md): a real session, what to ask an agent, what it asks first, what to do when it can't reach Postgres
- [Install and update](https://branchkit.dev/docs/install.md): what the script does, `pg_dump`, updates, the version for Node, uninstall
- [Env files](https://branchkit.dev/docs/env-files.md): how your app, migrations and tests get the right `DATABASE_URL`
- [Prisma and Drizzle](https://branchkit.dev/docs/prisma-and-drizzle.md): run a migration on a branch, undo it, bring it to `main`, and what to do when two branches have one
- [Alembic](https://branchkit.dev/docs/alembic.md): the same for Alembic and Flask-Migrate, and how to join two heads
- [Django](https://branchkit.dev/docs/django.md): the same for Django, and what a merge does with the rows that Django makes itself
- [Settings](https://branchkit.dev/docs/settings.md): `init`, sharing `branchkit.json` with a team, how the dev database is found
- [Switch branches](https://branchkit.dev/docs/switch-branches.md): the git hook, and what to do when the app shows another branch's data
- [Find a branch](https://branchkit.dev/docs/find-branches.md): what the words in `ls` mean, missing migrations, which database the app uses
- [Checkpoints and reset](https://branchkit.dev/docs/checkpoints.md): save, go back, or start again from the dev database
- [Compare databases](https://branchkit.dev/docs/compare-databases.md): tables, columns and rows that a branch changed, and what isn't compared
- [Merge data](https://branchkit.dev/docs/merge.md): conflicts, rows with the same id, leaving tables out, undo
- [Promote a branch](https://branchkit.dev/docs/promote.md): what you lose, and how to go back to the backup
- [Shared ids](https://branchkit.dev/docs/shared-ids.md): give branches ids that don't clash in a merge
- [Clean up](https://branchkit.dev/docs/clean-up.md): databases of deleted branches, dropping them automatically, protecting one
- [Every command](https://branchkit.dev/docs/commands.md): all commands and options in one list
- [JSON and error codes](https://branchkit.dev/docs/json-output.md): the keys of every result, exit codes, what each error code means
- [How it works](https://branchkit.dev/docs/how-it-works.md): what is on your server, which commands close connections, speed, limits

## More

- [Agent skill](https://raw.githubusercontent.com/jvandenaardweg/branchkit/main/apps/cli/skills/branchkit/SKILL.md): what `branchkit skill` prints
- [A separate Postgres database for every git worktree](https://branchkit.dev/blog/postgres-database-per-git-worktree.md): an article that shows how to do it by hand, and how to do it with Branchkit
- [Prisma wants to reset your database: how to keep your data](https://branchkit.dev/blog/prisma-reset-keep-your-data.md): an article about the five causes, with how to fix each one by hand, and how Branchkit keeps other branches from causing it
- [About Branchkit](https://branchkit.dev/about.md): why it was built, and who makes it
- [Source code](https://github.com/jvandenaardweg/branchkit)
- [Releases](https://github.com/jvandenaardweg/branchkit/releases)
- [Report an issue](https://github.com/jvandenaardweg/branchkit/issues)
