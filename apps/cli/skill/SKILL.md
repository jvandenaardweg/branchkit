---
name: branchkit
description: Ask the user "a branched database, or the shared one?", or take a branched one when nobody can answer, before work in a git repo touches its local dev Postgres. Use as soon as a task turns out to need a migration, a schema or model change, a seed, or a script or query that writes, also halfway through a conversation. Use it too for questions about a local dev database, such as which one an app uses or what changed in it on this branch, and to start from another branch's data, bring data to the main dev database, undo, reset or clean up databases, with the `branchkit` CLI.
---

# branchkit

All checkouts of a repo share one local dev database, **the base**. With `branchkit`, a git worktree or a branch gets a copy of
its own, so that its changes reach nobody else.

## Before the first change

Run `branchkit status` before you edit a schema, model or migration file, and before the first write to the database.

- **It has its own database, or uses the shared one by choice**: go on with that, without asking.
- **It has none yet, or this is the primary checkout on the base**: change nothing, files included, and ask the user: "This
  needs <the change>. A branched database, which only this branch uses, or the shared `<base>`, which every checkout uses?"
  A user who already said which one has answered. Then run `branchkit new` (`--from <branch>` copies another branch's
  database instead of the base), or `branchkit use-base` for the shared one.
- **Nobody can answer** (a subagent, a headless or scheduled run): take the branched one. Report its name, and that the shared
  one is unchanged.
- **"No connection string found"**: ask the user for the URL of the dev database, and save it with `branchkit init --url <url>`.

The **primary checkout** is the folder that was cloned, and the user works in it. A branched database there means:

- **A new worktree beside it**: `git worktree add ../<repo>-<branch> -b <branch>`, then `branchkit new` in that one. Take this when
  nobody can answer, and leave the user's folder as it is: copy the uncommitted changes that the task needs.
- **Or a branch in this folder, if the user picks that**: `git switch -c <branch>`, then `branchkit new`. End your report with this:
  the app that they run here has to be restarted.

## While you work

- **Start everything that uses the database with `branchkit run -- <command>`**: the app, migrations, seeds, `psql -c '<sql>'`.
  Env files can still lead to the base. It covers one command: in `run -- a && b`, b needs a `branchkit run --` of its own.
- **Before a script, migration or bulk change that is hard to undo**: `branchkit checkpoint save <name>`. To go back:
  `branchkit checkpoint restore <name>`. Both cut the connections to the database, which can stop an app: check that the user's
  app still runs. `reset` is no undo: it takes the newest data of the base.
- **Which database an app uses**: `branchkit check` asks Postgres, while an env file only says what the next start gets. When it
  finds no connection, request a page that reads the database (the code says which), and check again.
- **What this branch changed**: `branchkit diff` compares its database with the base, `branchkit diff <table>` lists the rows.

## What the user decides

`merge`, `promote`, `prune`, `reset`, `rm` and `checkpoint restore` change or drop data. **Without `--yes` they change nothing and
show what they would do**, so start with that. When it drops a database or loses rows that the user did not name, show them which
ones and wait for their answer, also when there is a backup: "clean up" or "make it the same" is not a yes to that yet. When it
is exactly what they asked for, pass `--yes`.

- **Data goes to the base only when the user asks for it**, with `branchkit merge <branch> --worktree <primary checkout>` and never
  with SQL of your own. It brings over what the branch changed. `promote` replaces the whole base with the branch's database.
- **Both sides changed a row**: show both values, and the user picks. The same goes for a warning.
- **The base lacks a migration**: ask whether to merge the code first and run its migrations on the base. On a yes, do both.

## The rest

`branchkit --help` lists all commands, `branchkit <command> --help` their flags. Exit 2 is a refusal: do what the message says, as
the same command gets the same answer.

- "Branchkit … is available": don't install it. Mention it at the end of your report.
- "Branchkit was updated from …": this text can be out of date, so read `branchkit skill`.
- A bug in Branchkit itself: offer `branchkit feedback "<text>"`. The issue is public: no names, data or paths.
