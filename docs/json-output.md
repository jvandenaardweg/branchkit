# JSON output and error codes

With `--json`, a script or a coding agent can read the result of a command. Then stdout is exactly one JSON object, and what
goes on meanwhile is on stderr:

```bash
branchkit describe add-sale "Add a sale price" --json | jq
```

```json
{
  "database": "shop_dev_add_sale",
  "description": "Add a sale price"
}
```

[`jq`](https://jqlang.org) only makes it easier to read here. Without it, the object is on one line. Leave it out in a script
that goes by the [exit code](#when-something-goes-wrong), because after a pipe you get the exit code of `jq`.

Nothing is asked. A command that would ask first refuses without `--yes`, so pass that once your user has agreed.

In these objects, `database` is the name of the database that the command is about, and `base` is your dev database, the one
your main branch uses.

## When something goes wrong

A command that got nowhere prints why, a code to go by, and whether it refused:

```bash
branchkit reset --json | jq
```

```json
{
  "error": "nothing is done yet. This REPLACES database \"shop_dev_add_sale\" with a fresh clone — its current data is lost. Ask first, then pass --yes",
  "code": "NEEDS_YES",
  "refused": true
}
```

Go by the [`code`](#error-codes) and not by the text, which can change. The exit code says which kind of problem it is:

| Exit code | `refused` | What it means |
|---|---|---|
| `0` | | It worked. |
| `1` | `false` | It failed. |
| `2` | `true` | It was typed wrong, or Branchkit refused. |

Some commands also end with 1 or 2 without an `error`. They then print their normal result, which says what is left to do:

- `status --wait` ends with 1 when your app doesn't use the right database, when no app connected in time, when it can't tell,
  or when nobody chose a database yet.
- `prune` ends with 1 when it could not drop one of the databases, and `uninstall` when something could not be removed.
- `merge` and `sync` end with 2 when a conflict is open. Nothing is written then.
- `merge` ends with 1 when rows of the branch did not come over. Everything else is written, and `stayed` and `heldBack` list
  those rows. A table that you leave out with `--skip` is in neither list. A `sync` ends with 0 then, because your dev database
  keeps the rows that stay behind.
- `update` ends with 2 for a version that breaks something. Nothing is installed until you pass `--yes`.

A command that is stopped, with `ctrl+c` or a kill, prints no JSON. It says `stopped before it was done` on stderr, and a shell
then sees the exit code 130 or 143, as for any program that is stopped.

## What each command prints

A name in `[{…}]` is a list of objects with those keys. `run`, `skill`, `--help` and `--version` always print text, and
`--version` gives a script only the number. `hook` and `feedback` are not here, as a script has no use for what they print.

Go to a command:

- Databases: [`new`](#new), [`describe`](#describe), [`reset`](#reset), [`use-base`](#use-base), [`env`](#env),
  [`rm`](#rm), [`prune`](#prune), [`protect`](#protect-and-unprotect), [`unprotect`](#protect-and-unprotect),
  [`checkpoint save`](#checkpoint-save-checkpoint-restore-and-checkpoint-rm),
  [`checkpoint restore`](#checkpoint-save-checkpoint-restore-and-checkpoint-rm),
  [`checkpoint rm`](#checkpoint-save-checkpoint-restore-and-checkpoint-rm), [`checkpoint ls`](#checkpoint-ls)
- Looking: [`status`](#status), [`diff`](#diff), [`diff <table>`](#diff-table),
  [`diff <table> <id>`](#diff-table-id), [`ls`](#ls-and-tree), [`tree`](#ls-and-tree)
- Merging: [`merge`](#merge-and-sync), [`sync`](#merge-and-sync), [`promote`](#promote), [`undo`](#undo-of-a-merge-or-sync),
  [`undo`](#undo-of-a-promote) of a promote, [`undo --list`](#undo---list)
- Setup and updates: [`config`](#config), [`init`](#init), [`update`](#update), [`uninstall`](#uninstall)

### Databases

#### `new`

```text
{database, url, envFile, created,
 changed, left, from, description, snapshot,
 dropped: [{name, checkpoints}],
 leftOver: [{name, dropsAt}]}
```

| Field | What it has |
|---|---|
| `created` | False when the database was already there. |
| `left` | The settings in files that could not be changed, and the file that overrides each. One with a `host` is [for a container](env-files.md#when-your-app-runs-in-a-container), and is never changed. |
| `description` | What `--about` recorded, or null without it. |
| `dropped` | The databases of deleted branches and worktrees that it dropped now. |
| `leftOver` | The databases whose worktree or branch is gone, and when `new` drops each. `dropsAt` is null when only `prune` does. |

#### `describe`

```text
{database, description}
```

`description` is null once it was taken away.

#### `reset`

```text
{database, url, envFile, changed, left, snapshot}
```

#### `use-base`

```text
{database, changed, left}
```

#### `env`

```text
{database, env}
```

`database` is null in the folder you cloned when it works on your dev database.

#### `rm`

```text
{database, dropped, checkpoints}
```

`dropped` is false when there was no database, and `database` is then null.

#### `prune`

```text
{orphans,
 unfinished: [{name, sizeBytes}],
 dropped: [{name, checkpoints}],
 skipped: [{name, reason, message}],
 failed: [{name, error, code}]}
```

| Field | What it has |
|---|---|
| `orphans` | What it found. `leftBehind` counts the rows that the last merge into your dev database left behind, which are nowhere else. |
| `unfinished` | What [a command that was stopped](clean-up.md#when-a-command-was-stopped) left. It is dropped with the `orphans`. |
| `skipped` | What was left alone. With the `reason` `switched`, only a `prune` with its name drops it. |

#### `protect` and `unprotect`

```text
{database, pinned}
```

`pinned` is true for a protected database, as in `ls`.

#### `checkpoint save`, `checkpoint restore` and `checkpoint rm`

```text
{database, checkpoint}
```

#### `checkpoint ls`

```text
{database, checkpoints: [{name, savedAt}]}
```

`database` is null when this folder has none of its own.

### Looking

#### `status`

```text
{state, database, base, branch,
 about: {source, text, number},
 worktree, from, clonedAt,
 migrations, uncheckedMigrations,
 checkpoints: [{name, savedAt}],
 settings, sharedIds, apps}
```

`state` says which database this worktree or branch uses:

| `state` | What it means |
|---|---|
| `own` | A database of its own. |
| `base` | Your dev database, because the user chose that. |
| `undecided` | Nobody chose yet, and `database` is null. |
| `primary` | This is the folder you cloned, on your dev database. |

The other fields:

| Field | What it has |
|---|---|
| `about` | As in [`ls`](#ls-and-tree). Null without a database of its own. |
| `worktree` | Null for a branch that no folder has checked out. |
| `migrations` | Those of `database`. Null without a migration tool, and for your dev database also while the folder you cloned is not on the main branch. |
| `uncheckedMigrations` | Migration folders that `migrations` says nothing about. With one of those, `promote` refuses. |
| `settings` | The settings in env files that lead to another database, and the `branch` that one belongs to. One with a `host` is [for a container](env-files.md#when-your-app-runs-in-a-container), and `new` leaves it alone. |
| `apps` | What your running apps use. Null when that can't be seen. |
| `sharedIds` | False when the database gives out [ids](shared-ids.md) by itself. Null without a database of its own, or when that has no counters. |

In `apps`:

| Field | What it has |
|---|---|
| `state` | `ok`, `wrong`, `none` when no app is connected, or `unknown` when the server hides which connection is whose. |
| `wrong` | The databases that the apps use and should not. |
| `clients` | The programs that are connected. |

#### `diff`

```text
{database, base, branch, migrations,
 schema: {tables, enums},
 data: {computedAt, tables, totals},
 notCompared}
```

In `data`, `added` is only in this branch, and `removed` only in your dev database. With `counts: null` the table differs,
but its rows can't be counted. `notCompared` names what it does not look at, such as views, and large objects when
one of the two databases has them.

#### `diff <table>`

```text
{database, base, branch, migrations,
 schema, data,
 rows: [{change, pk, columns}]}
```

`rows` has up to 1,000 of each kind.

#### `diff <table> <id>`

```text
{database, base, branch, table,
 row: {pk, base, branch}}
```

In `row`, `base` or `branch` is null for a side without the row. Long values are there in full.

#### `ls` and `tree`

```text
{databases, startCopies,
 unfinished: [{name, sizeBytes}],
 worktrees: [{path, branch, database, usesBase,
   about: {source, text, number}}]}
```

| Field | What it has |
|---|---|
| `databases` | A flat list with every database, also the snapshot. |
| `startCopies` | The older copies of your dev database that a merge or an `undo` still needs. `usedBy` says which databases began with one. |
| `unfinished` | What [a command that was stopped](clean-up.md#when-a-command-was-stopped) left. `branchkit prune` drops it. |
| `worktrees` | Every linked worktree. One with `database: null` and `usesBase: false` has a user who has not chosen yet. |
| `about` | [What the branch is about](find-branches.md#what-a-branch-is-about), or null. It is also in each of `databases`. |

The `source` of `about` is `description`, `pull_request`, `migration` or `commit`. `number` is that of the pull request, such
as `#12`.

Each of `databases` has these too:

| Field | What it has |
|---|---|
| `role` | `base`, `branch`, `checkpoint`, `backup` or `snapshot`. |
| `from` | The database it was copied from. |
| `pinned` | True for a [protected](clean-up.md#keep-a-database-whatever-happens) database. |
| `parent` | The one it is under in the list, which differs from `from` once that one is dropped. |
| `orphan` | True when its worktree or branch is gone for certain. |
| `doubt` | `{reason, message}` when no worktree here uses it, but something else may. |
| `found` | Only when you look for words: the commits, titles and migrations that have a word which its name and `about` don't have. |

With the `reason` `switched` in `doubt`, the worktree that made the database is on another branch now that its own was
deleted. The `message` explains it for every `reason`.

### Merging

#### `merge` and `sync`

```text
{merged, plan, from, into, tables,
 conflicts, stayed, heldBack, warnings}
```

You get the same object on the exit 2 of an open conflict, and on the exit 1 of a merge that lists rows in `stayed` or `heldBack`.

| Field | What it has |
|---|---|
| `plan` | The code for `--plan`. Null once it is merged. |
| `from` | The database that the rows come from. `into` is where they go. |
| `tables` | What was `inserted`, `updated` and `deleted` in each table. |
| `conflicts` | The open conflicts, see below. |
| `stayed` | The rows that did not come over, and the `reason`. With `isNew: false` a row is in both databases, and its change stayed behind. |
| `heldBack` | Rows that are in both databases, and still point at the same row as before, because the new row that they should point at stayed behind. |

Each of `conflicts` has what you need to settle it:

| Field | What it has |
|---|---|
| `take` | What to pass, as in `--take <take>=<side>`. |
| `choices` | The sides you can choose. When there is only one, that side leaves the row out. |
| `kind`, `because` | What clashes. A `kind` with `replaced-` means that your dev database was replaced since. |
| `values` | The row as it was (`start`), and as it is in the `base` and in the `branch`. |

#### `promote`

```text
{database, base, backup, diff}
```

`diff.data.totals.baseRowsLost` counts the rows of your dev database that are now only in the backup. `diff` is null when the
comparison failed.

#### `undo` of a merge or sync

```text
{undone, from, into, tables}
```

#### `undo` of a promote

```text
{undone, base, restored, backup}
```

`restored` is the backup that was put back, and `backup` what your dev database was until then.

#### `undo --list`

```text
{merges: [{from, into, mergedAt, tables}],
 promote: {from, promotedAt, backup}}
```

The newest merge is first. It has the merges in both directions. `promote` is the last promote, or null when that can't be
undone.

### Setup and updates

#### `config`

The setup in use, where each value has a `source`: `saved`, `project` for `branchkit.json`, `flag`, `env`, `dotenv`,
`detected`, `found`, `own` or `default`. It needs no server and never contains the connection string.

| Field | What it has |
|---|---|
| `sharedIds`, `autoPrune` | The two settings of `config set`. |
| `merge` | `{skip}`, the tables that every `merge` leaves alone. `projectMerge` has those from `branchkit.json`. |
| `problem` | Why a file can't be read. |
| `warnings` | What in `branchkit.json` does nothing. |

#### `init`

```text
{base, envFile, envKey, file, snapshotBuilt}
```

#### `update`

```text
{from, to, updated,
 changes: [{version, date, breaking, sections}],
 lastUpdate, notes}
```

You get the same object on the exit 2 of a version that breaks something. `updated` is false until it is installed, and
`sections` has lists of changes by their heading. With `--check`, when there is no newer version, `lastUpdate` has what
the last update brought, as `{from, changes}`. Otherwise it is null.

#### `uninstall`

```text
{project, base,
 databases: [{name, kind, branch, checkpoint, checkpointOf, createdAt, sizeBytes, otherClone}],
 parts,
 envFiles: [{file, keys, database}],
 projects: [{base, paths}],
 dropped, removed, kept,
 failed: [{name, error, code}]}
```

| Field | What it has |
|---|---|
| `project` | The folder you cloned, or null outside of a project. |
| `base` | The name of your dev database, or null when it doesn't touch your databases, as with `--keep-databases`. |
| `databases` | What it drops. `kind` is `branch`, `checkpoint`, `backup` or `copy`, such as the snapshot. `checkpointOf` is the database that a checkpoint is of. `otherClone` is the git folder of another clone that uses it. |
| `parts` | What else it removes, in words. |
| `envFiles` | The settings that lead to a database that is gone after this. They are yours to change. |
| `projects` | Other projects on this server that use Branchkit. |
| `dropped`, `removed` | What is gone of `databases` and `parts`. Both are empty with `--dry-run`. |
| `kept` | What it left alone and why, in words. |
| `failed` | What could not be removed. Then the setup stays, so that you can try again. |

## Error codes

The text of an error can change, but its `code` keeps the same name and meaning. There can be new codes.

| Code | What it means |
|---|---|
| `USAGE` | The command line lacks something, or has what doesn't go together. |
| `NEEDS_YES` | It asks first, and nobody can answer. Pass `--yes` once the user has agreed. |
| `UNDECIDED` | This worktree has no database of its own yet, and nobody chose: `new` or `use-base`. |
| `NOT_FOUND` | There is no such branch, folder, table, column, row or conflict. |
| `NOT_CHECKED_OUT` | No folder has that branch checked out, and this needs one. |
| `WRONG_CHECKOUT` | It has to run in another folder, which the error names. |
| **Your repo and setup** | |
| `NO_REPOSITORY` | This folder is not in a git repository. |
| `DETACHED_HEAD` | A branch has to be checked out for this. |
| `NO_MAIN_BRANCH` | git doesn't say which branch is the main one. |
| `NO_SETUP`, `BAD_SETUP` | There is no saved setup to change, or it can't be read. `init` makes a new one. |
| `BAD_PROJECT_FILE` | The project's [`branchkit.json`](settings.md#share-the-settings-with-your-team) has something that can't be used, or `config share` would put that in it. |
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
| `NO_DATABASE` | The branch has no database, or it is gone. |
| `PRIMARY_CHECKOUT` | The folder you cloned works on your dev database now, so there is no database of a branch for this. |
| `NOT_A_BRANCH_DATABASE` | It only works on the database of a branch, and this is another one. |
| `HAS_OWN_DATABASE` | This worktree has a database of its own, which has to go first. |
| `ALREADY_EXISTS` | That database or checkpoint is already there. |
| `NAME_TAKEN` | Something else has the name that this database would get. |
| `BAD_NAME` | No database can have that name. |
| `PROTECTED` | The database is protected: see `unprotect`. |
| `NO_CHECKPOINT` | There is no such checkpoint. |
| `USED_ELSEWHERE` | Another clone of the project still uses that database. Pass `--yes --even-if-used` once the user has agreed. |
| `IN_USE` | Something else still uses it. Try again when the error's reason is gone. |
| `CHANGED_MEANWHILE` | Something changed while it ran or while the question was open. Look again, and try again. |
| `HAS_SUBSCRIPTION` | The database has a logical replication subscription. |
| `OLD_COLLATION` | The server's sorting rules changed since the database was made. The error has what to run. |
| `SNAPSHOT_FAILED`, `COPY_FAILED` | The snapshot or the copy could not be made. |
| **Migrations** | |
| `MIGRATIONS_AHEAD` | The branch's database has migrations that your main branch lacks, or your main branch lacks the upgrade to Drizzle Kit 1.0. |
| `MIGRATIONS_BEHIND` | Your main branch has migrations that the branch's database lacks. |
| `MIGRATIONS_PENDING` | The code has migrations that were not run on its database yet, or that Drizzle Kit 1.0 would run again. |
| `MAIN_BEHIND_ORIGIN` | Your main branch has to be pulled first. |
| `MIGRATIONS_DIFFER` | The two databases of a merge don't have the same migrations. Or those of a promote, in a project where Branchkit didn't find the folder of your Drizzle migrations. |
| `MIGRATIONS_UNCHECKED` | The repo has several migration folders, and `promote` can check only one. |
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
