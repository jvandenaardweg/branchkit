---
name: branchkit
description: Ask the user "a branched database, or the shared one?", or take a branched one when nobody can answer, before work in a git repo touches its local dev Postgres. Use as soon as a task turns out to need a migration, a schema or model change, a seed, or a query that writes, also halfway through a conversation; and to compare, merge, checkpoint, roll back, fork, reset, list or drop branch databases with the `branchkit` CLI.
---

# branchkit

A git worktree can have its own database on the local dev Postgres, cloned from the
project's shared base database, and so can a branch in the primary checkout (the folder that was
cloned). Without one it works on the base, together with every
other checkout. Run every command **inside the worktree** (or pass `--worktree <path>`).
`branchkit <command> --help` lists the flags.

## Ask first

Whether work gets a branched database is the **user's choice**, every time. Most tasks
never need one, so ask at the moment this one turns out to: before the first edit to a
schema, model or migration file, and before the first command that writes to the database.

1. **Look** — `branchkit env --json`. Exit 0 with a `database`: the choice is made, so use
   that one and go on without asking. Exit 2 with "no database of its own": undecided, ask.
   `"database": null`: this is the primary checkout, on a branch that works on the base, see below.
2. **Ask** — one question through your multiple-choice question tool (`AskUserQuestion` in
   Claude Code, `AskQuestion` in Cursor / Grok Build, `question` in OpenCode,
   `request_user_input` in Codex), or as plain text when this session has none. Then wait
   for the answer: "This needs <the change>. Which database should it use?"
   - **Branched database**: a copy for this worktree only; the shared one stays as it is.
   - **Shared `<base>`**: the change reaches every checkout that uses it.

   A user who already said which one in this conversation has answered. When **nobody can
   answer** (a subagent, a headless or scheduled run, a user who is away), take the branched
   database: it can be dropped again, while a change to the shared one reaches every checkout.
   Say so in your report: the name of the database you made, that the shared one is
   unchanged, and that `branchkit rm` and then `branchkit use-base` puts this worktree on
   the shared one instead.
3. **Record the answer** — branched: `branchkit new --json`. Shared: `branchkit use-base
   --json`. Done when it exits 0; later sessions in this worktree then find the choice made.

In the **primary checkout** the main branch always works on the base, and any other branch does until
it gets its own database. Ask there in the same way, with these options:

- **A new worktree with its own database**: `git worktree add <path> -b <branch>`, then `branchkit new` inside it.
- **This folder, on a branch with its own database**: `git switch -c <branch>` while it is on the main branch, then
  `branchkit new --json`. An app that runs in this folder has to start again then, and after every switch between
  branches; `branchkit run` does that itself. When stderr says that the env file does not follow yet, offer the user
  `branchkit hook install`, and run it only on a yes: it adds a git hook to their clone.
- **Shared `<base>`**: there is nothing to record.

When nobody can answer, take the new worktree: this folder is the user's own, and stays on the branch and database they
left it on. Only when the task builds on changes that are not committed here, which a new worktree lacks, stop before the
change and report the question.

A user can also ask for either at any time: `branchkit new` gives a worktree on the base
its own database later on.

## Working in a worktree

1. **Know what `new` did** — it creates the database only when missing, and points this checkout's env files to it.
   Every setting that led to the base is changed in place, also in a plain `.env` that git ignores. Only a file that git
   tracks, or a link out of the worktree, stays as it is: `.env.local` beside it then overrides the setting. A worktree also
   gets `DATABASE_URL` in `.env.local`, or in another local env file it already has (or the variable and file the repo's
   saved setup names). Tell the user which files from the JSON: `envFile` has the connection, `changed` what was changed
   per file, `left` what stayed.
2. **Run the app and its tools on it** — `branchkit run -- <command>` (`run -- npx prisma
   migrate dev`, or on Prisma 8 `run -- npx prisma db migrate`; `run -- psql -c '<sql>'`
   for a query of your own). It works whichever env file the app reads; without it, an app that reads only a file in `left` is still on the base.
   Once the app runs, `branchkit check --json` proves it: done when `state` is `ok`. On
   `wrong`, stop the app before it writes to the base.
3. **Checkpoint before anything risky** — a migration, a seed script, a bulk `UPDATE` or
   `DELETE`: `branchkit checkpoint save <name>`. Done when it exits 0. Only a branched
   database has checkpoints, not the shared base.
4. **Roll back when it goes wrong** — `branchkit checkpoint restore <name> --yes` returns
   the database to the checkpoint, in place. Same name, same URL.

## Seeing what a branch changed

`branchkit diff` compares this worktree's database with the base and changes nothing. Use it to check
what a migration or a seed did, or to answer "what is different here?". Start wide, then zoom in:

1. `branchkit diff --json`: the migrations, tables, columns and enums that differ, and how many rows per table.
2. `branchkit diff <table> --json`: that table's columns, and per row that differs its key and which
   columns changed. No values.
3. `branchkit diff <table> <id> --json`: every value of that row, in the base and here. This is the user's
   data: ask for it only when the task needs the values. A key of more columns is given as separate words.

In a primary checkout that works on the base itself, the branch comes first: `branchkit diff <branch> --json`,
`branchkit diff <branch> <table> --json`.
Exit 0 says nothing about whether something differs.

## Bringing the data back to the base

Only when the user asks for it. There are two ways, and `merge` is the one to suggest:

- `branchkit merge` writes only the rows the branch changed, and keeps what the base got meanwhile.
- `branchkit promote` **replaces** the base with a copy of the branch's database: rows only the base has
  are gone from it afterwards.

### Merge

It writes to the checkout it runs in: `branchkit merge <branch>` in the primary checkout (or with
`--worktree <its path>`) goes into the base, `branchkit merge main` in a worktree brings the base's
changes into the branch's database.

1. **Merge the code first**, and run its migrations in the checkout that lacks them. While the two
   databases have different migrations it refuses (exit 2) and names them.
2. **Look**: `branchkit merge <branch> --dry-run --json` writes nothing. `tables` is what would change,
   `stayed` the new rows that can't come over because the other side gave out their number, and `heldBack` the
   references that keep their old value for that reason.
3. **Ask about every entry in `conflicts`**: both sides changed that row, the base was replaced and lacks what this branch
   had brought there (`replaced-…`), or it would break a rule (`kind` and `because` say which). Show the user `values` (`start` is what it was, then `base` and `branch`) and ask which side
   wins. With only one side in `choices`, that row can't come over as it is: taking that side leaves it out. Never pick one yourself, and never pass
   `--take base` or `--take branch` for everything unless they said that. Pass each answer as
   `--take <take>=<side>`, with the entry's `take` and one of its `choices`.
4. **Pass on every entry in `warnings`.** For a column that seems to hold an id, ask what it points at, or look
   it up in the code, and add the `--ref` that the warning gives. Without it, that row can end up pointing at another row.
5. **Merge**: on a yes, the same command with `--yes` in place of `--dry-run`. Tell the user what changed and which
   rows stayed behind. `branchkit merge --undo --yes` in the same checkout takes it back, until the branch is merged,
   migrated, reset, promoted or removed.

### Promote

1. **Merge the code first** — it refuses (exit 2) while a migration of this database is not in
   the main checkout, or, for a branch in the primary checkout, not committed on the main branch. The message names the migration and the fix; `--yes` does not skip this.
2. **Look** — `branchkit promote` without `--yes` changes nothing off a terminal: it prints what
   differs and what the base loses on stderr, and exits 2.
3. **Ask** — tell the user how many base rows and which base columns will be lost, any table it could not
   count, and that every app on the base is disconnected.
4. **Promote** — on a yes, `branchkit promote --yes --json`. Tell the user the name of the
   `backup` it returns: the old base. They go back to it by selecting it in `branchkit` and
   pressing `r`.

## Cleaning up after removed worktrees and branches

`branchkit prune` drops the databases of **all** removed worktrees of the repo, and of branches of the primary
checkout that were deleted, with their checkpoints and without a backup, also those of other sessions. So ask the user first, every time:

1. `branchkit prune --dry-run --json` lists them and changes nothing.
2. Show the user `orphans` (name, branch, checkpoints), and ask which ones may go.
3. `branchkit prune <name>... --yes --json` with exactly the names they agreed to: without names it also drops what
   became an orphan since. Then report `dropped` and `failed`. `skipped` says why the others were left alone.

`switched` in `skipped`: the branch was deleted, but its worktree goes on with another one, and the app there may still use the
database. Only a `prune` with its name drops it: tell the user the path when you ask.

## Other commands

To start from a sibling branch's data instead of the base: `branchkit new --from <branch>`
in the new worktree. `branchkit status --json` says how this checkout's database is doing. To see what
exists: `branchkit ls --json`, or `branchkit tree --json` for sizes, worktree paths and each branch's
migration state.

## Updating Branchkit

Every project and agent on this machine shares one Branchkit, so updating it is the user's choice. stderr can say:

- **"Branchkit … is available"**: finish your task first, then tell the user once, with what it brings.
- **"Branchkit was updated from …, with … breaking changes"**: somebody did that while you worked, and what you read here can
  be out of date. Read this skill again with `branchkit skill`, and the changes with the command in that line.

When the user wants the update:

1. **Look**: `branchkit update --check --json` installs nothing. `changes` has every version since the installed one,
   newest first, and `breaking` in it is what no longer works as it did.
2. **Ask**: tell the user what they get, what breaks first, and ask whether to install it.
3. **Update**: on a yes, `branchkit update --yes --json`. Then read this skill again with `branchkit skill`.
4. **Fix what broke**: look for what `breaking` names in the scripts, CI and agent instructions of this repo, and show the
   user what to change.

## Feedback about Branchkit

When Branchkit itself has a bug or lacks something, offer to report it. Ask the user before you run
`branchkit feedback "<text>"`: the issue is public. Describe the problem, with the error message
when there is one, and take out names, data, connection strings and paths. Off a terminal it only prints
the text and a link: give the user both. They submit it on GitHub, so never submit it for them.

## Reading the result

- **stdout is the result, stderr is progress.** With `--json`, stdout is exactly one JSON object. `database` is the name
  of the database the command is about, or null where it says so below, and a command that got nowhere gives
  `{error, refused}`: why, and whether that was a refusal (exit 2). Only `run`, `skill`, `--help` and `--version` print text.
  - `new` → `{database, url, envFile, created, changed, left, from, snapshot}`: `created` is false when the database was
    already there; `left` has the settings in files that could not be changed, and the file that overrides each.
  - `reset` → `{database, url, envFile, changed, left, snapshot}`; `use-base` → `{database, changed, left}`.
  - `status` → `{state, database, base, branch, worktree, from, clonedAt, migrations, uncheckedMigrations, checkpoints: [{name, savedAt}], settings, apps}`:
    `state` is `own`, `base` (the user chose the shared one), `undecided` (ask; `database` is null) or `primary` (the primary
    checkout, on the base); `uncheckedMigrations` are migration folders that `migrations` says nothing about, and with one of
    those `promote` refuses; `settings` and `apps` are what `check` finds (`apps`: null when that can't be seen).
  - `check` → `{state, database, wrong, clients, settings: [{key, file, database, branch}]}`: `database` is the one that this
    worktree should use; `settings` are those in env files that lead to another one, and `branch` whose that is.
  - `env` → `{database, env}`: `database` is null in a primary checkout that works on the base.
  - `diff` → `{database, base, branch, migrations, schema: {tables, enums}, data: {computedAt, tables, totals}}`: `added` is
    only in this branch, `removed` only in the base (`counts: null`: the table differs, but its rows can't be counted).
    `diff <table>` → `{database, base, branch, migrations, schema, data, rows: [{change, pk, columns}]}`, up to 1,000 of each kind.
    `diff <table> <id>` → `{database, base, branch, table, row: {pk, base, branch}}`, `null` for a side without the row.
  - `merge` → `{merged, from, into, tables, conflicts, stayed, heldBack, warnings}`, also on the exit 2 of an open conflict:
    `from` and `into` are databases, `tables` counts what was `inserted`, `updated` and `deleted` in each.
    `merge --undo` → `{undone, from, into, tables}`.
  - `promote` → `{database, base, backup, diff}`: `diff.data.totals.baseRowsLost` counts the base rows that are now only in
    the backup; `diff` is null when the comparison failed.
  - `checkpoint save`, `checkpoint restore` and `checkpoint rm` → `{database, checkpoint}`;
    `checkpoint ls` → `{database, checkpoints: [{name, savedAt}]}`: `database` is null when this checkout has none of its own.
  - `rm` → `{database, dropped, checkpoints}`: `dropped` is false when there was none, and `database` then null.
  - `prune` → `{orphans, dropped: [{name, checkpoints}], skipped: [{name, reason, message}], failed: [{name, error}]}`.
  - `ls` → `{databases: [{name, branch, from, checkpoints, current, pinned, clonedAt}], worktrees: [{path, branch, database, usesBase}]}`:
    every linked worktree; `database: null` with `usesBase: false` is one whose user has not chosen yet.
  - `tree` → `{databases, startCopies, worktrees}`: `databases` is a flat list: `from` is the database each was copied from,
    `parent` the one it is drawn under (they differ once the source has been dropped). `orphan: true`: its worktree or branch is
    gone for certain. `doubt: {reason, message}`: no worktree here uses it, but another clone may (`reason: "switched"`: its branch was deleted, its worktree is
    still there); never say of one with a doubt that it can go.
  - `update` → `{from, to, updated, changes: [{version, date, breaking, sections}], notes}`, also on the exit 2 of a version
    that breaks something: `updated` is false until it is installed, `sections` has lists of changes by their heading.
    `changelog` → `{from, to, changes: [{version, date, breaking, sections}]}`: `from` is the version you named, else the one
    before the last update, or null when that is not known: `changes` then has the installed version only.
  - `config` → the setup in use, each value with its `source` (`saved`, `flag`, `env`, `dotenv`, `detected`, `found`,
    `own`, `default`); it needs no server and never contains the connection string. `init` → `{base, envFile, envKey, file, snapshotBuilt}`.
- **Exit 0** done. **Exit 1** the operation failed; the message says why. **Exit 2** a
  guard *refused*: read the message and fix the cause. A refusal is deliberate, so
  repeating the same command gets the same refusal.

## What the help text leaves out

- **Destructive commands** (`reset`, `rm`, `prune`, `merge`, `promote`, `checkpoint restore`, `checkpoint rm`) ask for
  confirmation on a terminal and refuse with exit 2 off one. Pass `--yes` once the user
  has asked for that outcome.
- **`checkpoint save` and `new --from` disconnect the source database's clients** for the
  instant of the copy. A running dev server reconnects on its next query; if the command
  fails with "is being accessed by other users", a client reconnected mid-copy — run it
  again.
- **"no connection string found"** — the repo has no setup and no `DATABASE_URL`. Ask the
  user for the base database's URL, then `branchkit init --url <url> --json` saves it for
  every worktree (`--env-path` and `--env-key` when the app reads something other than
  `DATABASE_URL` from `.env.local`). The saved setup wins over `$DATABASE_URL`; `--url`
  wins over both.
- **"is a Branchkit branch database, not your base"** means `DATABASE_URL` in the
  environment points at a branch database (a shell that loaded `.env.local`) and nothing
  else names the base. Run with `--url <base database URL>`.
- **`check` exits 1 for anything but `ok`**, and 2 while no database was chosen. `none`: no app of this worktree is connected (start
  it, or pass `--wait 30`). `unknown`: Postgres runs in a container and several databases are
  in use; restart the app with `branchkit run --` and check again.
- **"you're on X, but DATABASE_URL in .env.local leads to …, the database of Y"**: the checkout was
  switched to another branch, and an app started without `branchkit run` writes to the database of Y. When X has a
  database, `branchkit new` points the env file to it. When X is the main branch, `branchkit use-base` does. Otherwise
  ask the user which one to use.
- **"is the database of the branch Y, which was called X before"**: this branch has the old name of a renamed one,
  whose data it must not get. Ask the user for another name, and rename this branch with `git branch -m <name>`.
- **"is left over from Y, a branch that was deleted"**: this worktree was on Y before, and its database does not go to the
  branch it is on now. When the user still needs that data here, `branchkit new --from <database>` copies it; plain
  `branchkit new` starts from the base. Never prune it without asking. Rename a branch with `git branch -m`, which keeps its database.
- **"it is left over from the branch Y, which was deleted — prune it, or rename this branch"**: both branches make the same
  database name. Ask the user: `branchkit prune <database>` drops the old data, and `git branch -m <name>` leaves it there.
- **"nothing records that Branchkit made it"**: a database that is not Branchkit's has the name this branch would get.
  Never drop or rename that one yourself: ask the user for another branch name (`git branch -m <name>`), or work on the
  base with `branchkit use-base`.
- **The first `new` in a project is slow**: it builds the clone template with
  `pg_dump | pg_restore`, of the server's major version or a newer one. Later ones
  copy only what changed.
- **A new or reset database has the base's schema and rows as of that moment.** `new` and
  `reset` first copy what changed in the base into the clone template. "full copy: …"
  (stderr) names why that took a copy of everything, for example a migration on the base.
  Only "warning: could not update …" means the new database has older data; it says from when.
- **`reset` goes back to the base's data, not to your last good state.** To undo your own
  changes, restore a checkpoint.
- **"points at a remote host"** means the connection string is not this machine. The
  tool creates databases and disconnects clients, so it stays on a local dev server;
  `--allow-remote` is the user's call, for a host they say is their own dev server.
- **A detached HEAD works too**: its database is named after the worktree's directory
  (`<prefix>wt_<dir>`) instead of a branch.
- **A failed `checkpoint restore` can leave the database missing.** The checkpoint is
  intact: run the restore again.
