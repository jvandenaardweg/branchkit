# JSON output and error codes

Every command takes `--json`. Then stdout is exactly one JSON object, and what goes on meanwhile is on stderr. Nothing is
asked: a command that would ask first refuses without `--yes`.

```bash
branchkit describe add-sale "Add a sale price" --json
```

```json
{"database":"shop_dev_add_sale","description":"Add a sale price"}
```

`database` is the name of the database that the command is about, or null where it says so below. In these
objects, `base` is your dev database.

Only `run`, `skill`, `--help` and `--version` print text. `--version` prints just the number to a script, and names
your system too on a terminal.

## When something goes wrong

A command that got nowhere prints `{error, code, refused}`: why, a code to go by, and whether it refused.

```bash
branchkit reset --json
```

```json
{"error":"nothing is done yet. This REPLACES database \"shop_dev_add_sale\" with a fresh clone — its current data is lost. Pass --yes once the user has agreed to this","code":"NEEDS_YES","refused":true}
```

`refused` is true with exit code 2, when it was typed wrong or Branchkit refused. It is false with exit code 1, when it
failed. Go by the [code](#error-codes) and not by the text, which can change.

The exit code is also 2 for a conflict in a merge, and for an update that breaks something. Those are results and not
errors: see `merge` and `update` below. In the same way, `check` ends with 1 when your app uses the wrong database, and `prune`
when it could not drop one.

## What each command prints

### Databases

- `new` → `{database, url, envFile, created, changed, left, from, description, snapshot, dropped: [{name, checkpoints}], leftOver: [{name, dropsAt}]}`:
  - `created` is false when the database was already there.
  - `left` has the settings in files that could not be changed, and the file that overrides each.
  - `leftOver` has the databases whose worktree or branch is gone, and when `new` drops each: null when only `prune` does.
  - `dropped` are the ones that it dropped now.
  - `description` is what `--about` recorded, and null without it.
- `describe` → `{database, description}`: `description` is null once it was taken away.
- `reset` → `{database, url, envFile, changed, left, snapshot}`
- `use-base` → `{database, changed, left}`.
- `env` → `{database, env}`: `database` is null in the folder you cloned when it works on your dev database.
- `rm` → `{database, dropped, checkpoints}`: `dropped` is false when there was none, and `database` then null.
- `prune` → `{orphans, dropped: [{name, checkpoints}], skipped: [{name, reason, message}], failed: [{name, error, code}]}`: `leftBehind` of an orphan counts its rows that the last merge into your dev database left behind, which are nowhere else. `skipped` has what was left alone, and with the `reason` `switched` only a `prune` with its name drops it.
- `protect` and `unprotect` → `{database, pinned}`: `pinned` is true for a protected database, as in `ls`.
- `checkpoint save`, `checkpoint restore` and `checkpoint rm` → `{database, checkpoint}`
- `checkpoint ls` → `{database, checkpoints: [{name, savedAt}]}`: `database` is null when this checkout has none of its own.

### Looking

- `status` → `{state, database, base, branch, about: {source, text, number}, worktree, from, clonedAt, migrations, uncheckedMigrations, checkpoints: [{name, savedAt}], settings, sharedIds, apps}`:
  - `about` is as in `ls`, and null without a database of its own.
  - `migrations` are those of `database`: null without a migration tool, and for your dev database also while the folder you cloned is not on the main branch.
  - `sharedIds` is false when the database gives out [ids](merge.md#share-ids-between-branches) by itself, and null without a database of its own or when that has no counters.
  - `state` is `own`, `base` (the user chose your dev database), `undecided` (nobody chose yet, and `database` is null) or `primary` (the folder you cloned, on your dev database).
  - `uncheckedMigrations` are migration folders that `migrations` says nothing about, and with one of those `promote` refuses.
  - `settings` and `apps` are what `check` finds (`apps`: null when that can't be seen).
  - `worktree` is null for a branch that no folder has checked out.
- `check` → `{state, database, wrong, clients, settings: [{key, file, database, branch}]}`: `database` is the one that this worktree should use; `settings` are those in env files that lead to another one, and `branch` whose that is.
- `diff` → `{database, base, branch, migrations, schema: {tables, enums}, data: {computedAt, tables, totals}, notCompared}`: `added` is only in this branch, `removed` only in your dev database (`counts: null`: the table differs, but its rows can't be counted). `notCompared` names what it does not look at, such as views.
- `diff <table>` → `{database, base, branch, migrations, schema, data, rows: [{change, pk, columns}]}`, up to 1,000 of each kind.
- `diff <table> <id>` → `{database, base, branch, table, row: {pk, base, branch}}`, `null` for a side without the row.
- `ls` and `tree` → `{databases, startCopies, worktrees: [{path, branch, database, usesBase, about: {source, text, number}}]}`:
  - `databases` is a flat list with every database, also the snapshot, and `role` says what each is: `base`, `branch`, `checkpoint`, `backup` or `snapshot`.
  - `from` is the one it was copied from, and `parent` the one it is under, which differs once the source has been dropped.
  - `startCopies` has the older copies of your dev database that a merge or `promote --undo` still needs, and `usedBy` which databases began with one.
  - `worktrees` has every linked worktree: `database: null` with `usesBase: false` is one whose user has not chosen yet.
  - `orphan: true`: its worktree or branch is gone for certain.
  - `doubt: {reason, message}`: no worktree here uses it, but another clone may, or with the `reason` `switched` the worktree that made it, which is on another branch now that its own was deleted.
  - `about` is [what the branch is about](find-branches.md#what-a-branch-is-about), here and in each of `databases`, or null. Its `source` is `description`, `pull_request`, `migration` or `commit`, and `number` that of the pull request, such as `#12`. With words to look for, only what has them is listed, and each of `databases` has `found`: the commits, titles and migrations that have a word which its name and `about` don't have.

### Merging

- `merge` and `sync` → `{merged, plan, from, into, tables, conflicts, stayed, heldBack, warnings}`, also on the exit 2 of an open conflict:
  - `from` and `into` are databases, `tables` counts what was `inserted`, `updated` and `deleted` in each. An open conflict has a `take` and `choices`, for `--take <take>=<side>`. With one side in `choices`, that side leaves the row out.
  - `kind` and `because` say what clashes, and a `kind` with `replaced-` that your dev database was replaced since.
  - `values` has the row as it was (`start`), and as it is in the `base` and in the `branch`.
  - `stayed` has the rows that did not come over and the `reason`, with `isNew: false` for one that is in both databases and whose change stayed behind.
  - `plan` is the code for `--plan`, and null once it is merged.
- `merge --undo` and `sync --undo` → `{undone, from, into, tables}`.
- `merge --list` and `sync --list` → `{merges: [{from, into, mergedAt, tables}]}`, the newest first, in both directions.
- `promote` → `{database, base, backup, diff}`: `diff.data.totals.baseRowsLost` counts the rows of your dev database that are now only in the backup; `diff` is null when the comparison failed.
- `promote --undo` → `{undone, base, restored, backup}`: `restored` is the backup that was put back, and `backup` what your dev database was until then.

### Setup and updates

- `config` → the setup in use, each value with its `source` (`saved`, `project` for `branchkit.json`, `flag`, `env`, `dotenv`, `detected`, `found`, `own`, `default`), among them `sharedIds` and `autoPrune`, and `merge: {skip}`, what every `merge` goes by, of which `projectMerge` is from `branchkit.json`. `problem` says why a file can't be read, and `warnings` what in `branchkit.json` does nothing; it needs no server and never contains the connection string.
- `init` → `{base, envFile, envKey, file, snapshotBuilt}`.
- `update` → `{from, to, updated, changes: [{version, date, breaking, sections}], notes}`, also on the exit 2 of a version that breaks something: `updated` is false until it is installed, `sections` has lists of changes by their heading.
- `changelog` → `{from, to, changes: [{version, date, breaking, sections}]}`: `from` is the version you named, else the one before the last update, or null when that is not known: `changes` then has the installed version only.
- `hook install` and `hook remove` → `{message}`.
- `feedback` → `{body, title, url}`, and it opens no browser.

## Error codes

An error can get another text, and its `code` never gets another name or meaning. New ones can be added.

| Code | What it means |
|---|---|
| `USAGE` | The command line lacks something, or has what doesn't go together. |
| `NEEDS_YES` | It asks first, and nobody can answer. Pass `--yes` once the user has agreed. |
| `UNDECIDED` | This worktree has no database of its own yet, and nobody chose: `new` or `use-base`. |
| `NOT_FOUND` | There is no such branch, folder, table, column, row or conflict. |
| `NOT_CHECKED_OUT` | No folder has that branch checked out, and this needs one. |
| `WRONG_CHECKOUT` | It has to run in another checkout, which the error names. |
| **Your repo and setup** | |
| `NO_REPOSITORY` | This folder is not in a git repository. |
| `DETACHED_HEAD` | A branch has to be checked out for this. |
| `NO_MAIN_BRANCH` | git doesn't say which branch is the main one. |
| `NO_SETUP`, `BAD_SETUP` | There is no saved setup to change, or it can't be read. `init` makes a new one. |
| `BAD_PROJECT_FILE` | The project's [`branchkit.json`](env-files.md#share-the-settings-with-your-team) has something that can't be used, or `config share` would put that in it. |
| `SET_BY_PROJECT` | The project's `branchkit.json` says so, and only a change of that file changes it. |
| `NOTHING_TO_SHARE` | The project's `branchkit.json` already has what `config share` would put in it, or your setup has nothing for it. |
| `BAD_ENV_FILE` | The connection string can't go into that env file. |
| `GIT_CONFIG`, `GIT_HOOK` | git's config can't be written, or the hook can't be added or taken out. |
| **Your Postgres** | |
| `NO_CONNECTION_STRING`, `BAD_CONNECTION_STRING` | There is none, packages name several databases, or it can't be used as it is. |
| `REMOTE_SERVER` | It is not a server on this computer: see `--allow-remote`. |
| `UNREACHABLE_SERVER` | Nothing answers there. |
| `NO_BASE`, `BAD_BASE` | The connection string leads to a database that doesn't exist, or to one that can't be your dev database. |
| `NO_PG_TOOLS`, `PG_TOOLS_FAILED` | There is no `pg_dump` and `pg_restore` for this server, or one of them stopped. |
| `MISSING_RIGHTS` | The user of the connection string may not do this. |
| `POSTGRES_ERROR` | Postgres refused something. The error is what it said. |
| **Databases** | |
| `NO_DATABASE` | This checkout or that branch has no database, or it is gone. |
| `PRIMARY_CHECKOUT` | This checkout works on your dev database, so it has no database of its own for this. |
| `NOT_A_BRANCH_DATABASE` | It only works on the database of a branch, and this is another one. |
| `HAS_OWN_DATABASE` | This worktree has a database of its own, which has to go first. |
| `ALREADY_EXISTS` | That database or checkpoint is already there. |
| `NAME_TAKEN` | Something else has the name that this database would get. |
| `BAD_NAME` | No database can have that name. |
| `PROTECTED` | The database is protected: see `unprotect`. |
| `NO_CHECKPOINT` | There is no such checkpoint. |
| `IN_USE` | Something else is busy with it. Try again later. |
| `CHANGED_MEANWHILE` | Something changed while it ran or while the question was open. Look again, and try again. |
| `HAS_SUBSCRIPTION` | The database has a logical replication subscription. |
| `OLD_COLLATION` | The server's sorting rules changed since the database was made. The error has what to run. |
| `SNAPSHOT_FAILED`, `COPY_FAILED` | The snapshot or the copy could not be made. |
| **Migrations** | |
| `MIGRATIONS_AHEAD` | The branch's database has migrations that your main branch lacks. |
| `MIGRATIONS_BEHIND` | Your main branch has migrations that the branch's database lacks. |
| `MIGRATIONS_PENDING` | Not all migrations of the checkout were run on its database. |
| `MAIN_BEHIND_ORIGIN` | Your main branch has to be pulled first. |
| `MIGRATIONS_DIFFER` | The two databases of a merge don't have the same migrations. |
| `MIGRATIONS_UNCHECKED` | The repo has migration folders that Branchkit doesn't check. |
| `MIGRATIONS_UNREADABLE`, `MIGRATIONS_FAILED` | They can't be read, or can't be run on the data that the branch began with. |
| **Merge and diff** | |
| `PLAN_CHANGED` | The merge would do something else than what was shown with that `--plan`. Nothing was written. |
| `BREAKS_RULE` | A row would break a rule of its table. |
| `TABLES_DIFFER` | The two databases, or the one before and after, don't have the same tables. |
| `TABLE_NOT_MERGEABLE` | A table with changes that can't be merged. `--skip` leaves it alone. |
| `NO_PRIMARY_KEY` | The rows of that table can't be told apart. |
| `NO_MERGE_START` | The copy of what the branch began with is gone. |
| `MERGE_FAILED` | The merge stopped halfway, and nothing was written. |
| `MERGE_NOT_NOTED` | The rows were merged, and only that could not be noted. Merge once more. |
| `NOTHING_TO_UNDO`, `UNDO_LOST` | There is no merge, sync or promote to undo, or what the undo needs is gone. |
| `CHANGED_SINCE_MERGE` | What was written after the merge is in the way of the undo. Nothing was changed. |
| **The rest** | |
| `CANT_UPDATE`, `UPDATE_FAILED` | This `branchkit` was not installed by `install.sh`, or the update did not work. |
| `NO_PROGRAM` | A program that it has to start is not installed. |
| `SECRET_IN_TEXT` | The text for `feedback` looks like it has a password in it. |
| `FAILED` | Anything else. The error says what. |
