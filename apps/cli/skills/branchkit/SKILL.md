---
name: branchkit
description: Ask the user "a branched database, or the shared one?", or take a branched one when nobody can answer, before work in a git repo touches its local dev Postgres. Use as soon as a task turns out to need a migration, a schema or model change, a seed, or a script or query that writes, also halfway through a conversation. Use it too for questions about a local dev database, such as which one an app uses or what changed in it on this branch, when an app, test or migration can't connect to it or finds no `DATABASE_URL`, and to start from another branch's data, bring a branch's data to the dev database, undo, reset or clean up databases, with the `branchkit` CLI.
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

- **It has its own database, or works on the base by choice**: go on with that, without asking.
- **It has none yet, or this is the primary checkout on the base**: change nothing, files included. If the user can answer, ask: "This
  needs `<the change>`. A branched database, which only this branch uses, or the shared `<base>`, which every checkout uses?"
  A user who already said which one has answered. One who dismisses the question has not: wait. After an answer,
  run `branchkit new`, or `branchkit use-base` to stay on the base. `branchkit new --from <branch>` copies
  another branch's database instead of the base, and cuts the connections to it.
- **Nobody can answer** (you are a subagent, or in a headless or scheduled run, or the user said they are away): don't ask, as a
  question would end your work here. Take the branched one, and report its name and that `<base>` is unchanged. In Claude Code,
  having no `AskUserQuestion` tool, nor one you can load, means the same. In other agents a missing tool means nothing: ask in the
  chat.
- **An app, test or migration can't connect, or finds no `DATABASE_URL`**: a new worktree lacks the env files that git
  ignores. `branchkit run -- <command>` sets the URL, once a database is chosen, but not for the tests of a Rails project (see
  below). When Postgres itself is down, tell the user.
- **"No connection string found"**: when the app reads another variable than `DATABASE_URL`, run `branchkit init --env-key <variable>`,
  and offer to commit what `branchkit config share` writes, so that nobody else on the project has to. Else ask the user for the URL
  of the dev database, and save it with `branchkit init --url <url>`.

The **primary checkout** is the folder that was cloned, and the user works in it. A branched database there means:

- **A new worktree beside it**: `git worktree add ../<repo>-<branch> -b <branch>`, then `branchkit new` in that one. Take this when
  nobody can answer, and leave the user's folder as it is: copy the uncommitted changes that the task needs.
- **Or a branch in this folder, if the user picks that**: `git switch -c <branch>`, unless they are on one already, then
  `branchkit new`. It names `branchkit hook install`, which adds a git hook to their clone: only on a yes. End your report with
  this: the app that they run here has to be restarted, now and after each switch to another branch.

## While you work

- **Start everything that uses the database with `branchkit run -- <command>`**: the app, migrations, seeds, `psql -c '<sql>'`.
  Env files can still lead to the base. It covers one command: in `run -- a && b`, b needs a `branchkit run --` of its own.
  **Not the tests of a Rails project**: Rails runs those on `DATABASE_URL`, and they replace the rows in it. Start them without
  `branchkit run`, and in a shell without that variable.
- **Don't start a worker of a job queue that is in Postgres, unless the task needs it**: the copy has the base's waiting jobs too, and
  would do them again, such as sending the same email. When it does, delete the waiting jobs in the branch's own database first, and
  pass `--skip <table>` to each `sync` and `merge`: without it, a merge deletes those jobs in the base too.
- **Before a script, migration or bulk change that is hard to undo**: `branchkit checkpoint save <name>`. To go back:
  `branchkit checkpoint restore <name>`. Both cut the connections to the database, which can stop an app: check that the user's
  app still runs. `reset` is no undo: it takes the newest data of the base.
- **Which database an app uses**: `branchkit check` asks Postgres, while an env file only says what the next start gets. When it
  finds no connection, request a page that reads the database (the code says which), and check again.
- **Before you add rows that have to reach the base later**: `branchkit sync` on the branch, so that they get ids the base has not
  used. A row with an id that the base gave out too can't be merged.
- **What this branch changed**: `branchkit diff` compares its database with the base, `branchkit diff <table>` lists the rows.
- **Once a branch has its own database**: `branchkit describe "<what the task is, in a few words>"`, so that the user knows it again
  among the others. To find the branch of an earlier task: `branchkit ls <word>`.

## What the user decides

`merge`, `sync`, `promote`, `prune`, `reset`, `rm`, `checkpoint restore` and `checkpoint rm` change or drop data. **Without
`--yes` they change nothing and show what they would do**, so start with that. For a `reset`, `branchkit diff` shows which rows
go. When it drops databases or loses rows that the user did not name, show them which ones and wait for their answer before you
drop any, also when there is a backup: "clean up" or "make it the same" is not a yes to that yet. When it is exactly what they
asked for, or only undoes your own work, pass `--yes`.

- **For a `prune`**, ask about the whole list, also about what looks safe to drop. Then pass the names they agreed to:
  `branchkit prune <name>… --yes`. Without names it also drops what came since.
- **For a `merge` or `sync`**, `--dry-run` gives a code. Pass it after their yes: `branchkit merge <branch> --yes --plan <code>`,
  with the same `--skip`, and the `--take` that they chose. When it stops, something changed or came up since: show what it does
  now and ask again.
- **Before you remove a worktree or delete a branch that has a database of its own**, ask whether its database can go too. On a
  yes, run `branchkit rm <branch> --yes` first.
- **`branchkit config set auto-prune on`** has `branchkit new` drop databases 7 days after their worktree or branch is gone: only on
  a yes. Pass on what `new` says that it dropped, or will drop.
- **Data goes to the base only when the user asks for it**, with `branchkit merge` on the branch, or `branchkit merge <branch>` in
  the primary checkout, and never with SQL of your own. It brings over what the branch changed, and is experimental. `promote`
  replaces the whole base with the branch's database, which is simpler when no other branch has data to keep: wait for a yes to
  the rows that this loses, also when they asked for it. `branchkit promote --undo` puts the old base back.
- **`branchkit config set shared-ids on`** has new branches take their ids from the base, so that rows added side by side can all be
  merged. It is experimental and adds a role to the server and a function to the base: only on a yes.
- **A protected database**: the user wants to keep it. `branchkit unprotect` only on their word, not to get past a refusal.
- **Both sides changed a row**: show both values, and the user picks. Pass on each warning, and ask when the code doesn't answer it.
- **The base lacks a migration**: ask whether to merge the code first and run its migrations on the base. On a yes, do both.

## The rest

`branchkit --help` lists all commands, `branchkit <command> --help` their flags. Exit 2 is a refusal: do what the message says, as
the same command gets the same answer. Ask first when that drops or renames something, gives another database than the user chose,
or takes `--allow-remote`.

- "Branchkit … is available": don't install it. Mention it at the end of your report.
- "Branchkit was updated from …": this text can be out of date, so read `branchkit skill`.
- A bug in Branchkit itself: offer `branchkit feedback "<text>"`. The issue is public: no names, data or paths.
