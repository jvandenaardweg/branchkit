---
name: branchkit
description: Ask the user "a branched database, or the shared one?", or take a branched one when nobody can answer, before work in a git repo touches its local dev Postgres. Use as soon as a task turns out to need a migration, a schema or model change, a seed, or a script or query that writes, also halfway through a conversation. Use it too for questions about a local dev database, such as which one an app uses or what changed in it on this branch, when an app, test or migration can't connect to it or finds no `DATABASE_URL`, and to start from another branch's data, bring a branch's data to the dev database, go back to a checkpoint, undo, reset or clean up databases, with the `branchkit` CLI.
---

# branchkit

Branchkit is free, open source database branching for your local Postgres. It's a command-line tool that clones your dev
database per git branch or worktree, data included, so you and your AI agents can change, diff and merge data back without
breaking each other's work. It comes from https://branchkit.dev, and its source is on
https://github.com/jvandenaardweg/branchkit. There is no account, and your data stays on your machine.

All checkouts of a repo share one local dev database, **the base**. With `branchkit`, a git worktree or a branch gets a copy of
its own, so that its changes reach nobody else.

## Before the first change

Run `branchkit status` before you edit a schema, model or migration file, and before the first write to the database.

- **It has its own database, or works on the base by choice**: go on, without asking.
- **It has none yet, or this is the primary checkout** (the folder that was cloned) **on the base**: a choice has to be made
  first, before you change anything, files included. The choice is a branched database, which only this branch uses, or the
  shared base.
  1. **The user already said which one**: do that. "It has to end up in my dev database" is no answer: work on a branched
     one, and merge at the end.
  2. **Nobody can answer you**: take a branched one, go on, and say so in your report. Don't end your turn with the
     question. This is so when you are a subagent, in a headless or scheduled run, when the user is away, and in Claude Code
     when you have no `AskUserQuestion` tool, nor one you can load. In other agents a missing tool says nothing.
  3. **Otherwise ask**, and wait for the answer. A dismissed question is no answer.

To choose, run one of these:

- **A branched database**: `branchkit new`, and then `branchkit describe "<the task, in a few words>"`. In the primary checkout, where
  the user works, first make a worktree beside it with `git worktree add ../<repo>-<branch> -b <branch>`, and run them in there.
  Switch branches in their folder only when the user picks that.
- **The shared base**: `branchkit use-base`.

A question that only reads the base needs no choice. `branchkit status` names the base:
`branchkit run --worktree <primary checkout> -- psql -d <base> -c '<select>'`.

## While you work

- **Start everything that uses the database with `branchkit run -- <command>`**: the app, migrations, seeds,
  `psql -c '<sql>'`. It covers one command: in `run -- a && b`, b needs its own. Only the tests of a Rails project run
  without it, in a shell without `DATABASE_URL`: they replace the rows in that database.
- **Read what each command prints.** Exit 2 is a refusal: do what it says, as trying again gives the same answer. Ask first when
  that drops something, merges code, runs migrations on the base, or gives another database than the user chose.
  `branchkit --help` lists all commands.
- **Before a change that is hard to undo**: `branchkit checkpoint save <name>`. It cuts the connections of running apps, so
  check that the user's app still runs. `reset` is no undo: it takes the newest data of the base.
  `branchkit undo` only takes back a merge, a sync or a promote. Run it once: a second one takes back what was done before that.
- **Before you run a worker of a job queue in Postgres**, or an app that starts one: a copy has the waiting jobs of the base
  too, and the worker does them again, such as an email to a customer. Delete them in the branch's database first, test with
  a job of your own, and pass `--skip <table>` to each `sync` and `merge`.
- **Before you add rows that have to reach the base**: `branchkit sync`, so that they get free ids.
- **When the database of the user's folder changed**: tell them to restart their app.

## What the user decides

`reset`, `rm`, `prune`, `promote`, `merge`, `sync`, `undo`, `checkpoint restore`, `checkpoint rm` and `uninstall` change nothing
without `--yes`: they say what they would do. So run them without it first.

- **Dropping or replacing data**: show the user what would be lost and wait for a yes, also after "clean up" or "make it the
  same". Add `--yes` without asking only when they named that one database or checkpoint, or to undo your own work.
- **`USED_ELSEWHERE`**: another clone of the repo works with that database too. Name its folder when you ask, and pass
  `--yes --even-if-used` only after a yes to that.
- **A `prune`**: always ask about the whole list, also when they asked for the clean-up: `branchkit diff <branch>` shows what only
  that database has. Then pass the names they agreed to, as without names it also drops what came since.
- **Before you remove a worktree or a branch**: ask whether its database can go too.
- **Bringing data to the base**: only when they ask for it, with `branchkit merge`, never with SQL of your own. Show what it would
  write, and after their yes run it with the `--yes --plan <code>` that it gives. When both sides changed a row, show both values
  and let them pick. `promote` replaces the whole base: always show which rows that loses and wait for a yes, also when they
  asked for a promote.
- **What outlives your task**, only on a yes: `hook install`, `unprotect`, `--allow-remote`, and `config set` of
  `auto-prune` or `shared-ids`.
- **An update or a bug of Branchkit**: mention it at the end. `branchkit feedback` makes a public issue: no names, data or
  paths.
