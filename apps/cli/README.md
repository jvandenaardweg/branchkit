# The Branchkit CLI

Database branching for local Postgres with **no desktop app**: no account, no required
config, one program with its own `pg_dump` and `pg_restore` inside. This is the main way to use Branchkit, by hand and with AI
agents. It shares only `@branchkit/core` and `@branchkit/node` with the desktop app (beta),
so both derive the same database names.

Your dev database, the one your main branch uses, is called **the base** here. Every copy starts from it.

[Setup](#setup) • [Interactive view](#interactive-view) • [Env files and `run`](#fitting-your-setup) •
[Without worktrees](#branches-without-worktrees) • [Install, update, uninstall](#install) • [JSON output](#json-output) • [Agent skill](#agent-skill) • [How it works](#how-it-works) •
[Migrations](#migrations) • [Compared with other tools](#compared-with-other-tools) •
[Known limits](#known-limits)

```bash
branchkit init                   # optional: guided setup, once per repo
cd ~/code/shop-add-sale          # any git worktree of your repo
branchkit new                    # when it needs one: its own database, and its env files point to it
branchkit hook install           # no worktrees? then the env file follows when you switch branches
branchkit status                 # which database this worktree uses, and how it is doing
branchkit checkpoint save before-migration
branchkit checkpoint restore before-migration
branchkit new --from add-sale    # on another branch: fork that branch's data
branchkit describe "Add a sale"  # what this branch is for, so that you know it again in the list
branchkit ls                     # every branch and its database, what it is about and where it is checked out
branchkit ls sale                # only the branches that are about a sale
branchkit diff                   # which tables differ from the base; then: diff products, diff products 1042
branchkit diff add-sale          # the same for another branch, from any folder
branchkit reset                  # fresh clone of the snapshot
branchkit sync                   # bring what the base got in the meantime into this database
branchkit merge                  # bring what this branch changed into the base
branchkit protect                # nothing drops or replaces this database, until `branchkit unprotect`
branchkit promote                # make this database the new base, once its migrations are on main
branchkit rm                     # drop the database and its checkpoints
```

A command works on the branch you're on. Where the table has a `[branch]`, you can name another one and stay where you are:
`branchkit status add-sale` does what `branchkit status` does in the folder of that branch. With `run`, `env`, `use-base` and
`checkpoint`, name it as `--worktree add-sale`. A branch that no folder has checked out can still be named for `status`, `diff`, `merge`, `sync`, `protect` and `rm`.

| Verb | What it does | Destructive |
|---|---|---|
| `init` | Guided setup: base database, env file, variable, first snapshot. | no |
| `new [branch]` | Clone the snapshot into this worktree's database if it is missing; point the worktree's env files to it: settings that led to the base in place, a `.env` that git ignores included, and its URL in [the env file your project uses](#which-env-file). In the primary checkout: a database for the branch it is on. | no |
| `use-base` | Keep this worktree on the shared base, and remember that. In the primary checkout there is nothing to remember: a branch without a database of its own uses the base there. | no |
| `run <command>` | Run a command, with or without a `--` before it, with every variable that leads to the base leading to the database this worktree uses; asks first while that is undecided. In the primary checkout it starts the command again when you switch to a branch with another database. | no |
| `env` | Print those variables for a shell. | no |
| `status [branch]` | The database this worktree uses: what it was copied from and when, its migration state, the app that is connected to it, and its checkpoints. Says so when nothing was chosen yet. | no |
| `check [branch]` | Ask Postgres which database the apps running in this worktree really use. | no |
| `diff`, `diff <table>`, `diff <table> <id>` | Compare this database with the base: which tables differ, what differs in one table, or in one row. For another branch, name that first: `diff <branch> <table>`. Of a branch and a table with the same name it takes the table, unless you give that as `--table <table>`. | no |
| `sync [branch]` | Experimental. Bring the rows that changed in the base since the branch began into the branch, and keep what the branch changed. `--dry-run` only shows them, `--undo` takes the last sync back, and `--list` shows what can be undone. | yes |
| `merge [branch]` | Experimental. The other way round: bring the rows that the branch changed into the base, and keep the rest of it. With the same options. | yes |
| `new --from <branch>` | Fork: clone another branch's database instead of the snapshot. That closes the connections to it for a moment. | no |
| `checkpoint save <name>` | Save point of this database, kept beside it. | no |
| `checkpoint restore <name>` | Roll this database back to a save point, in place. | yes |
| `checkpoint rm <name>` | Drop a save point. | yes |
| `new --fresh`, `reset --fresh` | Rebuild the snapshot from base in full first, instead of copying only what changed. | — |
| `new --about "<text>"` | Say what the branch is for, as `describe` does. | — |
| `reset [branch]` | Replace this database with a fresh clone of the snapshot. | yes |
| `promote [branch]` | Replace the base with a copy of this database, after a backup of the base. Shows what the base would lose first. `--undo` puts that backup back. | yes |
| `rm [branch]` | Drop this database and its checkpoints. | yes |
| `protect [branch]`, `unprotect [branch]` | Keep this database, or that of the branch you name, from being dropped or replaced: `rm`, `reset`, `prune`, `checkpoint restore` and a merge into it refuse until `unprotect`. `status`, `ls` and the interactive view show a 🔒 after the name of a protected one. | no |
| `prune [database…]` | List the branch databases whose worktree or branch is gone, and drop them, or only the named ones, with their checkpoints after a yes. `--dry-run` only lists them. | yes |
| `describe [branch] "<text>"` | Say what this branch, or the one you name, is for. `ls`, `status` and the interactive view show it. It is kept with the database, also through a `reset`, and replaces what was there. It can have 200 characters. An empty text takes it away. | no |
| `ls` | Every branch and its database, under the one it was copied from, with [what it is about](#what-a-branch-is-about), its worktree, size and migration state. A worktree without a database of its own is a row too: `uses shop_dev` once it chose the base, `not chosen yet` until then. `tree` is the same command. | no |
| `ls <word>…` | Only the branches that have all of these words in their name, their description or their work. | no |
| `checkpoint ls` | List this database's checkpoints. | no |
| `hook install`, `hook remove` | Add a git hook that points the env file of the primary checkout to the right database when you switch branches, or take it out again. | no |
| `update` | Install the newest Branchkit and show what changed. `--check` shows what changed without installing it. | no |
| `changelog [version]` | What the last update brought, or what changed in every version after the one you name. | no |
| `feedback [message]` | Write a GitHub issue about Branchkit and open it in your browser. Branchkit itself sends nothing: you see the whole text first, and submit it on GitHub yourself. It holds what you typed and the versions of Branchkit, Node, your system and Postgres. | no |
| `config` | The setup every command uses and where each value comes from (saved, [`branchkit.json`](#settings-for-your-team), a flag, `$DATABASE_URL`, an env file, detected). Works with the server down, never prints the connection string. | no |
| `config set <setting> <on\|off>` | Turn a setting on or off. `auto-prune` has `new` [drop left-over databases](#left-over-databases) by itself. `shared-ids` has new branch databases take their [ids](../../docs/merge.md#share-ids-between-branches) from the base, which is experimental. `init` changes the rest of the setup. | no |
| `config share` | Put what a team can share in [`branchkit.json`](#settings-for-your-team). | no |

### If you know git

A command has git's name where it does to your data what git does to your code, and its own name elsewhere:

| git | Branchkit | |
|---|---|---|
| `git worktree add`, `git checkout -b` | `new` | Run it in the new worktree, or on the new branch. Git makes the branch, Branchkit its database. |
| `git status` | `status` | |
| `git diff main` | `diff`, `diff main` | In the primary checkout: `diff <branch>`. |
| `git merge <branch>`, on main | `merge <branch>`, or `merge` on the branch | It always goes into the base. `merge --undo` takes it back. |
| `git merge main`, `git pull`, `git rebase main` | `sync` | It always goes into the branch. `sync --undo` takes it back. |
| `git stash`, `git commit` | `checkpoint save <name>` | A database has no history: only a checkpoint can bring back what was in it. |
| `git restore`, `git stash apply` | `checkpoint restore <name>` | |
| `git reset --hard main` | `reset` | You get the base's data as it is now, not as it was when the branch began. |
| `git branch` | `ls` | |
| `git branch -D <branch>` | `rm <branch>` | The branch itself stays: only its database goes. |
| `git worktree prune` | `prune` | It drops the databases of worktrees and branches that are gone. |
| `git config` | `config` | It shows the setup. `config set` turns `auto-prune` or `shared-ids` on or off, and `init` changes the rest. |

A word that can only mean one command runs that one, and says so: `create` is `new`, `list` is `ls`, `delete`, `drop` and
`remove` are `rm`, `pull` is `sync`, `upgrade` is `update` and `hooks` is `hook`. After `checkpoint`, `create` is `save`. Type
another word of git, such as `branchkit checkout`, and it says what to use.

## Setup

`branchkit init` looks for the base database, migrations, env file and pg tools, shows
what it found in one summary, and saves it on Enter. A first run starts by saying what
Branchkit does; a repo that is set up shows its current setup. `e` changes something first: the
base from a list of the server's databases (or a URL), the env file, the variable name, the
folder of the pg tools, and whether a remote host is allowed. Switching to another base says
which databases of the old one stay behind on the server, unlisted.
A URL that names no database lists the ones on that server. Branchkit's own copies are
never a base, and `postgres` only when your app keeps its tables there.
A connection that fails says why and can't be saved; neither can an env file git tracks,
since the URL carries a password. For an env file git would pick up, the summary says that
it adds a line to `.git/info/exclude`. After a switch of env file or variable, the worktrees still
have their URL where it was written before: it offers to move it, which writes the new line
in each worktree first and then removes the old one (and a file that held nothing else).
It asks at the switch only, so a no leaves the old lines to you.
A variable that another env file still sets is left, since `new` would write it back, and so
is a line that leads to another database. When the server's `pg_dump`/`pg_restore` are missing it
offers to install them with Homebrew or to use a folder you name. It asks once whether you use an [AI coding agent](#agent-skill).
Then it builds the first snapshot, so the first `new` is fast. Bare `branchkit` starts with this setup in a repo
that has none saved; `q` skips it and opens the list with what was detected. After a setup the
list opens on the first worktree that still has to choose, where `enter` and then `new` gives it its database: that
is the whole first run. `branchkit init` itself ends with the next step for the branch or worktree you are in. While there is no branch database yet, the list says how to get one.

The setup is saved in `.git/branchkit.json` (readable by you alone): shared by every
worktree, never committed. `branchkit config` shows it, with where each value comes from. Run
`init` again to change it, or delete the file to go back to detection. Every other verb works
without it. `new` and `use-base` save it too when you give them a `--url` that no env file here has, as the next command
could not find the base without it.

### Settings for your team

A project can have a `branchkit.json` of its own, in its top folder and committed with the code, for what is true for everyone
who works on it. Then a teammate runs `branchkit new` without any setup. Every line is optional, and most projects need no file:
when the app reads `DATABASE_URL` from an env file, Branchkit finds that by itself.

```json
{
  "envKey": "POSTGRES_URL",
  "envFile": "apps/web/.env.local",
  "migrations": "packages/db/prisma/migrations",
  "merge": { "skip": ["audit"] }
}
```

| Setting | What it says |
|---|---|
| `envKey` | The variable that the app reads. |
| `envFile` | The env file that each worktree gets its URL in. Leave it out to have Branchkit find that in each worktree. Git has to ignore the file for everyone, by a line in `.gitignore`: `new` refuses to write a password to it without. |
| `migrations` | The folder with the migrations that Branchkit compares, in a project where it finds the wrong one. While there are none in it, `promote` and `merge` refuse. In a project with several folders `promote` still refuses, as it can check only one. |
| `merge` | The tables that every `merge` leaves alone (`skip`). |

`branchkit config share` writes the variable and the env file from your own setup into the file, for you to commit. What is
there already stays.

- **It wins over your own setup** in `.git/branchkit.json`, which stays as it is: `init` always saved a variable, also when nobody
  chose one. `init` shows what is from the file and does not offer to change it. The tables for `merge` of both are added together.
- **A worktree goes by the copy on its own branch**, so a branch that renames the variable works right away. A branch from before the
  file goes by the one on the main branch. The base and the migrations are always looked up with the main branch's copy: nobody
  else's branch decides which database is your base.
- **It only has facts about the code.** The connection string, `--allow-remote`, `auto-prune`, `shared-ids` and the folder of
  the pg tools are your own: in this file they do nothing, and a warning says so. So does a setting that your version does not know.
  A value that can't be used is refused, such as an env file outside the project or in `.git`, or a variable
  without a word such as `URL` or `DATABASE` in its name.
- After the file starts to name another variable or env file, run `branchkit new` again in the worktrees that you have.
  Versions up to 0.5.0 don't read the file, and neither does the desktop app.

### Without questions

Off a terminal, or with `--json` or `--yes`, `init` asks nothing: it takes `--url`,
`--env-path`, `--env-key` and `--no-snapshot`, detects the rest, and exits 2 without
saving when something can't be used. It never edits a worktree's env file: after a switch
of env file or variable it names the lines that stay, on stderr: `new` in a worktree writes
the new line, and the old one is yours to remove.

## Interactive view

Run **`branchkit`** with no verb on a terminal to get `ls` as a full-screen view. Select a row with ↑/↓ or
j/k, and press `enter` for a list of what you can do with it. What a command does too has the name of that command:

| Row | What you can do |
|---|---|
| base | `new`, while this worktree or the branch of the primary checkout has no database · `copy url` · `back up` |
| branch database | `diff` · `sync` · `merge` · `checkpoint` · `reset` · `promote` · `new from this`, for this worktree while it has no database · `describe` · `copy url` · `write env file` · `protect` or `unprotect` · `rm` |
| checkpoint, backup | `restore` · `rm` |
| worktree without a database | `new` · `use-base`, while it has not chosen · on the base: `copy url` · `write env file` |

`merge`, `sync` and `promote` first show what they change, and `reset`, `restore` and `rm` say what is lost. All of
them ask `[y/N]`. A merge with a conflict can't be done here: the view shows the command that settles it.

`diff` opens the comparison with the base: the tables that differ. `enter` on a table
shows its columns and rows that differ, `enter` on a row its old and new values, and `Esc` goes back
a step.

The last column says [what each branch is about](#what-a-branch-is-about). A panel under the list shows the selected row in full:
that text and where it comes from, a database's connection string
(password included — these are local dev databases), its worktree, whether that
worktree's env file points at it, where it came from, its migration state and
checkpoints. Actions run in the background, with a line for each under the panel: the current step, a
progress bar for dump/restore copies and the elapsed time, with the outcome below. Meanwhile you can go on with
other databases. What would touch a database that a running action holds has to wait until that finishes.
`q` does not quit while an action runs; `ctrl+c` does, and a clone it can't stop halfway is finished first.

`write env file` writes [the same file `new` does](#which-env-file). `copy url` uses `pbcopy`/`clip`/`wl-copy`/`xclip`/`xsel`,
falling back to the terminal's own clipboard (OSC 52), which also works over SSH. `/` finds a database: type some letters of
its name in the right order, such as `adsa` for `shop_dev_add_sale`, or a word of [its work](#what-a-branch-is-about), and `Enter`
goes to it. `?` lists the view's keys, `ctrl+r`
reads the databases again after something else changed them, `Esc` backs out of a list or a question, and
`q` quits. Off a terminal, or with `--json`, bare `branchkit`
prints the plain `ls`, for scripts and agents.

## Optional, and your choice

A worktree gets its own database when you say so. Often you only find out halfway that a
branch needs one, so nothing creates it in advance, and `branchkit new` works at any moment.
Until you choose, `run` asks on a terminal: its own database, the shared base from now on, or
"Not now", where the cursor starts: the base this once, and the same question next time.
Off a terminal, `run`, `env` and `check` exit 2 and say which question to put to the user,
which is what an agent sees. When nobody can answer, for example in a scheduled run, it is told to run
`branchkit new`, not to pick the shared base for you, and to say so in its report. `branchkit use-base` is the
other answer: the worktree stays on the shared base, its settings lead there, and nothing
asks again. That choice lives in the worktree's git admin directory, so it goes with the
worktree, and `new` replaces it. After `rm` the question is open again.

## Fitting your setup

**Settings are matched by value, not by name.** `new` looks through the env files of the
worktree, packages included, for everything that leads to the base (or to another branch
database) and points all of it at the worktree's database: URLs under any name, and
separate parts such as `PGDATABASE` or `DB_NAME`. Credentials, parameters, quotes and
comments stay. Another database (`shop_test`) or another server is never touched. Nor is one that
Branchkit did not make, like a test database `shop_dev_test`, also when your tests still have to make it: then
it goes by the setting, which is in `.env.test` or has `TEST` in its name. These files are not written:

- A file **git tracks** is not written, because the URL holds a password. The setting is
  overridden in `.env.local` beside it.
- A file that is a **link out of the worktree** is not written: it is usually the primary
  checkout's own `.env`. It is overridden the same way.

### Which env file

A new worktree has no env files, as git ignores those. `new` writes the URL to the first of these that fits:

1. The file that `init` saved, or that [`branchkit.json`](#settings-for-your-team) names.
2. `.env`, when that is the only env file in the primary checkout with the variable and git ignores it in the worktree. Tools
   that read only `.env`, such as Prisma 7 and Drizzle with plain `dotenv`, then work without `run`.
3. The worktree's own `.env.development.local`, `.env.local` or `.envrc`.
4. A new `.env.local`.

A worktree that has the variable in one of the files of 3 keeps it there. When its own `.env` names
another database, that line stays, and `.env.local` overrides it. A package that has its settings in a `.env` in the
primary checkout gets them in a `.env` too, when git ignores it.

An env file that Branchkit makes is readable for you only. One that is there keeps its permissions.

An override only helps an app that reads `.env.local`, and plain `dotenv` reads only `.env`. `new` says when that can
matter, and `run` settles it:

```bash
branchkit run -- npm run dev              # real variables win over env files
branchkit run -- npx prisma migrate dev   # Prisma 7; on Prisma 8: npx prisma db migrate
infisical run -- branchkit run -- npm run dev   # secret managers: branchkit goes last
eval "$(branchkit env)"                   # or export them, e.g. from an .envrc
```

`run` and `env` also set `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD` and `PGDATABASE`, as far as the URL says them, so
a plain `psql` opens the worktree's database too. When the URL asks for encryption or turns it off, they set `PGSSLMODE` and the variables
for the certificates as well. They leave all of these out when a setting of yours counts on something else in
them: another `PGDATABASE` in `.env.test`, or a second URL without a role or without `sslmode`. A command that is `psql` or
`pg_dump` itself always gets them.

`run` passes the exit code on. In the primary checkout, on a branch that uses the base, it starts the
command unchanged, so it can go into a shared `package.json` script. Only `psql`, `pg_dump` and the like, which read no
env file, are led to the base there, unless your shell sets `PGDATABASE` or `PGSERVICE`. It sets `PGAPPNAME` unless you did.

**`check` proves it.** It reads the server's own list of connections and finds the process
behind each one, so it does not matter which language or loader the app uses. It exits 0
only when this worktree's apps are on this worktree's database; `--wait 30` gives an app
time to start.

```text
✗ this worktree uses shop_dev, not shop_dev_feature — run `branchkit new` and restart the app, …
  node (pid 49807)  1 connection  shop_dev
```

**After `git switch` inside a worktree**, its env files still lead to the database of the branch that was
checked out before. `check`, `run` and `status` say so:

```text
you're on feature/b, but DATABASE_URL in .env.local leads to shop_dev_feature_a, the database of feature/a
```

`run` starts the command on the right database anyway; an app that you start without it uses the other one.
`branchkit new` points the worktree to the database of the branch it is on now, which it makes when there is none,
and `branchkit use-base` to the shared one.

A **checkpoint** rolls one database back; a **fork** starts a new one from a sibling;
**reset** goes back to the snapshot of base.

A branch also has the settings of base (`ALTER DATABASE … SET`, such as a `search_path`), but not what `GRANT` gave on
the database itself. Postgres copies neither, and one that your role may not set is named in a warning.

The snapshot is a cache of base, and every `new` and `reset` brings it up to date first, so a
branch database has base's rows as they are at that moment. Only the rows that changed are
copied, while your app stays connected to base and keeps writing. On a 5 GB database `new`
takes 3 to 8 seconds in all, and about 15 after rows were deleted from its largest table.

When that can't be done, Branchkit makes a full copy and says why, for example after a
migration on base, or when more than a third of the data changed. With nothing connected to
base that is a copy of its files, which takes seconds. Otherwise it is a `pg_dump | pg_restore`,
which takes 40 seconds to 2 minutes at 5 GB. The new copy is built beside the snapshot and
swapped in, so a failed one leaves the old snapshot intact, and the branch database then gets
that one, with a warning.

Copying only the changed rows needs a superuser, which the default role of a Homebrew or
Docker Postgres is. With another role every `new` and `reset` makes a full copy.

Branchkit also keeps the data each branch database began with, which is what tells later which
side changed a row. While base stays the same, that is the snapshot itself. Once base has
changed, the next `new` or `reset` keeps the old snapshot as `start_<base>_<id>`, until the last
branch database and checkpoint that began with it are gone. On Postgres 18 and later, on a disk
that can share files between copies (APFS, XFS, Btrfs), that takes no time and no space.
Elsewhere it is one more copy of base. The first `merge` of a branch, also with `--dry-run`, gives it such a
copy of its own when it still shares one. `ls` says how many of these copies there are and counts them in its total.

**`diff` shows what a branch changed.** It compares this worktree's database with the base as they
both are now, reads only, and needs no migration tool. It has three steps, each closer than the last:

```text
$ branchkit diff
feature/coupons compared with base

  TABLE        COLUMNS    ROWS
  coupons      new table  3 new
  customers    same       2 only in base
  events       same       5,006 instead of 5,000
  order_items  same       3 new · 2 only in base
  products     3 changed  2 new · 3 changed · 1 only in base

  Migration  20261220140000_add_coupons is new
  Enum       product_status: archived is new

Not compared: views, functions, triggers, sequences, row level security

$ branchkit diff products
products compared with base

  COLUMN      BASE         THIS BRANCH
  summary     varchar(80)  text
  coupon_id   –            integer, references coupons(id)
  legacy_sku  text         –

  ROW                 COLUMNS THAT DIFFER
  1042  changed       status, price, coupon_id
  1043  changed       price
  1045  changed       status
  1047  new
  1048  new
  1031  only in base

$ branchkit diff products 1042
products 1042 compared with base

  COLUMN      BASE    THIS BRANCH
  status      draft   active
  price       12.00   15.00
  coupon_id   –       1
  legacy_sku  L-1042  –

  The other 3 columns are the same.
```

- For another branch, and in the primary checkout, which works on the base itself, name the branch first:
  `branchkit diff feature/coupons products`. That also works when the branch's worktree is gone. In a worktree,
  `branchkit diff main` is the same as `branchkit diff`.
- It reads every table of both databases, which can take a minute when they are large. On a terminal it
  shows which table it is at.
- `diff <table>` lists 10 rows of each kind. For more, open the table in `branchkit`.
- A row is found by its primary key, given as separate words when that has more columns. So a row that
  both databases added under the same id counts as one changed row, and the rows of a table can't be
  listed without a primary key, with another one in each database, or when there are over 500,000.
- `only in base` can be a row the branch deleted, or one the base got after the branch was made.
- A row is also `changed` when it has a value in a column that only the branch has. The value that the column's
  default gave every row when it was added doesn't count, or a new `NOT NULL DEFAULT 0` would list the whole table.
- Views, functions, triggers, sequences, partitions, collations and row level security are not compared, nor are the
  order of an enum's values and a second index that is the same as another. `diff` ends with a line about the main ones,
  so that "No differences" is not taken for more than it is.
- It exits 0 whether or not something differs. `--json` has the same three steps, with up to 1,000 rows
  of each kind for a table, and long values in full for a row. Only a row has values in it.

**`merge` and `sync` bring over what changed, and keep the rest.** Both are experimental. `merge` writes the changes of a branch
to the base, and `sync` those of the base to the branch. They work on the branch you're on, or on the one you name, and the
first line says what goes where. When only one branch has data to keep, `promote` is simpler. [Merge the data of a branch](../../docs/merge.md) explains all of it: conflicts, new rows with the same
id, what it needs and what it can't do.

- Two other spellings still work. `merge main`, on a branch, is `sync`, and `sync main` too. But `merge` with the name of a third
  branch is refused there: git would merge that into your branch, and here it would go into the base.
- `--dry-run` only shows what it would do, and `--undo` takes it back. `sync --undo` is about the last sync of the branch.
  `merge --undo` is about the last merge into the base in the primary checkout, and on a branch about what was done last with that:
  a merge or a sync. Before it does anything, it says which one that is. It puts back only the values that the merge wrote. What was written since stays, also in another column of the same row. When one of the merge's
  values changed again, it changes nothing, says which one and exits 2.
- `merge --undo <branch>` takes back the merge of that branch, also when others were merged after it, and `--list` shows what can
  be undone, in both directions. That is only the last merge or sync of each branch, and only until a migration changes the tables
  or the branch's database is gone. One from before another that can't be undone, can't be either.
- `--plan <code>` merges only what was shown with that code: by `--dry-run`, by a merge that waits for a conflict to be settled, or
  by one without `--yes` where nobody can answer. When the merge would do anything else by now, it writes nothing, shows that with
  its new code, and exits 2. Pass the same `--skip`. With the code of an open conflict, `--take` settles that conflict.
  When this brings up a conflict or a warning that was not shown, it stops as well. A yes on a terminal is also only for what was
  on the screen. `--yes` without `--plan` merges whatever is there at that moment.
- `--take` settles conflicts: `--take products:1042=branch` for a row, `--take products=base` for a table, `--take base` for
  everything. Nothing is written while one is open.
- `--skip audit,sessions` leaves tables alone, in this merge only. To leave them out of every merge, put them in
  [`branchkit.json`](#settings-for-your-team). Versions up to 0.7.0 remembered them in the saved setup. What they saved still
  counts, and every merge says so, until you take `merge` out of `.git/branchkit.json`.

**`promote` replaces the base.** The base becomes a copy of this worktree's database. It is not a merge:
rows that only the base has are gone from it afterwards, and so are its versions of rows that differ. So it
shows the tables that differ first, what is lost, and asks:

```text
Data: 5 tables differ · 3 base rows will be overwritten · 5 base rows will be lost · base columns lost: products.legacy_sku · not counted: rows of events
This REPLACES shop_dev with a copy of shop_dev_feature_coupons and disconnects its clients. …
```

- **Merge the code first.** It refuses, also with `--yes`, while this database's migrations are not
  the main checkout's: one that is not merged yet, one of main's that is missing here, one that is
  not applied, or one that is on origin but not pulled. Without Prisma or Drizzle there is nothing
  to check, and it says so.
- **It needs a single migration folder.** Branchkit can check only one, so in a repo with several it refuses and
  names them. Folders that git ignores don't count, nor do those for another database than Postgres, such as SQLite. Merge the branch's code, run its migrations on the base and
  bring its rows over with `merge` instead.
- **The old base is kept**, as `shop_dev_bak_<timestamp>`. `branchkit promote --undo` puts it back, and first makes a backup of
  what the base is by then, with what you wrote to it since the promote. An older backup is in `branchkit`: select it and press
  `enter` to put it back, or to drop it when you no longer need it.
- The copy is made beside the base, which stays in use until it is ready. Then the base is renamed
  to the backup and the copy to the base, in one transaction: its clients are disconnected for a
  moment (about 0.1 seconds, also for a large database), and a promote that fails or is stopped
  before that changes nothing. What they write while the copy is made is in the backup only. Once the
  base is being replaced, `ctrl+c` first waits for the snapshot to match it; pressing it again quits
  at once.
- What is in both keeps the owner and the permissions (`GRANT`) it has in the base, and what this branch granted since it was
  made is added. So does the database itself. What only a superuser can set is named in a warning, and the promote goes on.
  A `REVOKE` or a change of owner that you made in the branch does not come along: run it again on the base afterwards.
  Foreign servers, languages and large objects belong to the role that promotes, without the permissions they had.
- This worktree keeps its database, and the snapshot is replaced too, so the next `new` starts from the
  new base. Other branch databases stay as they are.
- The `Data` line names the tables whose rows were not counted, and every column that only the base
  has, because its values go too.

### Left-over databases

**`prune` drops what removed worktrees and deleted branches left behind.** Run it in any checkout of the repo. It shows each
database with its size, age, branch, old folder and checkpoints, and asks once for all of them:

```text
1 database whose worktree or branch is gone:

  shop_dev_old_search
    398 MB · created 21d ago · branch old-search still exists
    worktree was ~/code/shop-old-search
    with its 1 checkpoint: before_migration

Left alone:
  shop_dev_api  1 open connection (psql)

This DROPS 1 database and 1 checkpoint. There is no backup of them. Continue? [y/N]
```

- It only drops a database that was made for a worktree of this clone, when git no longer has that. It leaves alone,
  and says why, one that is protected, in use, made or also used in another clone of the repo, or of the branch that
  the main checkout is on now. One that was [made in the primary checkout](#branches-without-worktrees) goes only once its branch is deleted.
- When you deleted the branch while its worktree goes on with another one, it says where that is, and drops the database only
  by name: the app in that worktree can still work on it.
- One that was made before Branchkit recorded the clone is left alone too. `new` in its worktree records it.
  After you move the repo, run `new` in its worktrees again: a copy at another place counts as another clone.
- When the branch was renamed, it says so: "branch feature/login still exists (it was called feature/a)". A branch
  that is not there "is gone too", or "was deleted or renamed" when the database is from before Branchkit
  could tell these apart.
- Name databases to drop only those: `branchkit prune shop_dev_old_search`.
- After a worktree's folder is deleted by hand, git still has a record of it: run `git worktree prune` first.
  If you moved the folder instead, `git worktree repair` in it brings the worktree back.
- A fork of a dropped database is a full copy, so it stays.
- It looks again right before each drop, and skips a database that changed since you saw the list. It never
  disconnects anybody: Postgres refuses to drop what a client is connected to. When one drop fails, it goes on
  with the others, names the one that failed and exits 1.
- To drop one that it leaves alone, or a checkpoint that stayed behind, select it in `branchkit` and press `enter`
  (a protected one first needs `unprotect`).

**`new` can do that by itself, 7 days later.** It is off until you turn it on with
`branchkit config set auto-prune on`. While it is off, `new` only says how many databases are left over.

- Once it is on, every `new` in this clone looks for databases that `prune` would list. The 7 days start when it first sees
  one, and it then says how to keep it. The first `new` after those days drops it with its checkpoints, and says so. There is
  no backup. Nothing runs in the background, so without a `new` nothing is dropped.
- Check the branch out again within those days, and `new` gives you the same database. The days also start again for one
  that was in use, and a protected one is never dropped.
- It leaves alone whatever `prune` leaves alone. A database with rows that the last merge left behind is only dropped by `prune`.
- After a worktree's folder is deleted by hand, it only names the database, until you run `git worktree prune`.

### Every command

Every command takes `--worktree <path>` (default: cwd; the branch it is on will do as well), `--url`, `--json` and `--yes`.
Destructive commands confirm on a terminal and refuse without `--yes` off one, or with `--json`. Exit
codes: 0 ok, 1 failed, 2 usage error or guard refusal.

With `--json`, stdout is [one JSON object](#json-output).

```text
shop  ·  localhost:5432  ·  PostgreSQL 18  ·  6 databases, 1 checkpoint  ·  2.8 GB

● shop_dev                        412 MB  main · ~/code/shop
├─ ● shop_dev_add_sale            428 MB  add-sale · Add a sale price · ~/code/shop-add-sale  ✓ same migrations
│  ├─ ◆ before_migration          428 MB  checkpoint · 14m ago
│  └─ ● shop_dev_hotfix           428 MB  hotfix · add coupons · ~/code/shop-hotfix           ▲ 1 not on main  ← here
├─ ○ shop_dev_old_search          398 MB  old-search is gone · created 21d ago
├─ ○ fix-tax                           -  uses shop_dev · no unmerged commits · ~/code/shop-fix-tax
└─ ◇ shop_dev_bak_20261213120000  412 MB  backup · 2d ago

Not listed: shop_snapshot (412 MB), which Branchkit needs for new databases and merges
```

`ls` uses the same migration verdicts as the desktop app. A fork whose source was
dropped moves up under the base, marked `forked from …`. One that `is gone` has lost its branch or its worktree
for certain, as `prune` judges it. When its branch was deleted while its worktree goes on with another, it says `left over`. One that no worktree here uses, but that may still be in use, says `other clone`
or `unclear`: in `branchkit` its details say why, and so does the question before a drop. Colour is for terminals
only and honours `NO_COLOR`; `--json` prints the rows as a flat list with a `parent` each.

### What a branch is about

An agent often gives a branch a name that says little. So `ls`, `status` and the interactive view say what each one is about. That is the first of
these that there is:

1. The description that you or your agent gave it, with `branchkit describe "<text>"` or `branchkit new --about "<text>"`.
2. The title of the pull request it was merged with, also when the branch is deleted.
3. Its newest migration that is not on the main branch, and not of the branch that it is a fork of. With Drizzle, which makes up the names of migrations, only when it has no commits.
4. Its first commit that is not on the main branch, nor on a branch that it was made from.

In the lists, a branch without any of these says `no unmerged commits`.

Branchkit reads the last three from the git history in your clone. It asks GitHub nothing and fetches nothing, so it knows a merge once
you pulled it. It finds the title in the merge commit that GitHub or GitLab makes. After a squash or a rebase there is none,
and it goes by the migration or the commit.

`branchkit ls <word>…` looks for words in all of these, and in the names and every commit of a branch:

```text
$ branchkit ls discounts
shop  ·  localhost:5432  ·  PostgreSQL 18  ·  5 databases  ·  37.9 MB

● shop_dev_add_sale  7.6 MB  add-sale · Add a sale price · ~/code/shop-add-sale
  found in: Round discounts to a cent
● shop_dev_fix_tax   7.6 MB  fix-tax · Fix the tax on discounts · ~/code/shop-fix-tax
```

Two guards keep a zero-config tool from surprising you (both exit 2):

- **The main branch has no branch database.** In the primary checkout it works on the base, and so does a
  detached HEAD: `new` and `reset` refuse there.
- **Local Postgres only.** A connection string whose host is not this machine is
  refused; `--allow-remote`, or a yes in `init`'s change menu, accepts one (a container's service name, a dev VM). When
  the host is the name of a Compose service, such as `db`, give `init --url` the address on your own machine instead,
  such as `localhost:5432`. The host and port must be in the URL itself: a string whose `?host=`/`?port=` parameters
  (or `$PGHOST`/`$PGPORT`) would send SQL and `pg_dump`/`pg_restore` to different
  servers is always refused.

Connections are encrypted when the connection string asks for it, by the same rules as `psql`: `sslmode=require`
encrypts, `verify-ca` and `verify-full` also check the server's certificate, and `sslrootcert`, `sslcert` and `sslkey`
name the files. Branchkit stops when the server can't do what is asked. `allow` and `prefer` are fine without
encryption, so with those it connects without. A string that says nothing leaves it to `$PGSSLMODE`.

A worktree finds its database by a **link**, not by its branch name alone: `new` writes
a random token into the worktree's own git admin directory (`.git/worktrees/<id>/branchkit-id`)
and the same token into the database's provenance, with the clone it is of (an id in
`.git/branchkit-repo-id`, and its path). A branch rename or a `git worktree move`
keeps the database (`new` says so: "its branch was renamed from …"), while switching the
worktree to another branch that still exists gives that branch its own database; removing the worktree
deletes the token, which is how `ls` and `prune` know that nothing uses the database any more. Databases made before
links existed, and what a removed worktree on the same branch left, are picked up by their
branch-derived name and linked by the next command that uses them. A database with such a name that Branchkit has no
record on is never taken: it can be yours, like a test database `app_dev_test` beside a branch `test`. Commands on that branch
then refuse until you rename the branch or that database; `use-base` works. They refuse one that a worktree of another
clone or project still uses in the same way. Once that clone is deleted or moved, or the worktree is removed, the branch gets it.

After you delete a branch, no other branch gets its database: not the one its worktree goes on with, nor one whose name
makes the same database name. `status`, `run` and `new` say where it is. `branchkit new --from <database>` copies it for the
branch you are on, and `branchkit prune <database>` drops it. When you make the same branch again, that goes on with it. So rename a
branch with `git branch -m`: a new branch and a delete of the old one look like a deleted branch.

The branch has an id too, once it has a database: `branch.<name>.branchkitid` in the clone's git config, and the
same id in the database's provenance, with the clone's path, since a copied repository has the same config. Git moves it along when you rename the branch and removes it when you delete
the branch. In the primary checkout, which has no link, the branch finds its database by that id, and
`branch.<name>.branchkitdb` beside it has the names of the database and of the branch it was recorded for, for the git hook. So when the worktree is gone, the database still goes with the renamed branch to the next worktree. A new
branch with the old name does not get it: Branchkit then refuses, and asks you to rename that branch. A rename counts once
a command such as `run` or `env` ran on the renamed branch: if you delete that branch before one did, a new branch with the old
name does get the database. A database from before these ids gets one from the next command that uses it. Where the git config can't be written, the
database is found by its link and its name only.

A worktree on a detached HEAD (`grok -w`, `git worktree add --detach`) gets `<prefix>wt_<dir>`,
named after its directory. During a rebase a worktree keeps the database of the branch being
rebased; on any other detached HEAD, one that has databases of several branches is refused.

## Branches without worktrees

In the primary checkout, the folder you cloned, a branch works on the base until you give it a database of its own:

```bash
git switch -c feature/coupons    # or: git checkout -b feature/coupons
branchkit new                    # a database for this branch, and the env file leads to it
branchkit hook install           # once per clone, unless you said yes when `new` offered it: the env file follows a switch
branchkit run -- npm run dev     # after a switch it starts again, on the database of that branch
```

- **A switch never makes a database.** Only `new` does, for the branches where you want one. The others use the base.
- **The hook** runs after `git switch` and `git checkout`. It points the env file to the database of the branch you are on
  now, or to the base for a branch without one. It only changes the name of the database in the settings you
  have, works while Postgres is down, and never makes a switch fail.
- With git 2.54 or newer it goes into the git config of your clone and runs beside other hooks, such as Husky's.
  An older git has one file for it: `hook install` adds that when there is none, and otherwise prints the line to add to yours.
  That line does nothing for a colleague who doesn't have Branchkit. The line of 0.4.0 and older prints an error for them at
  every switch: replace it with the new one, `(PATH="$PATH:$HOME/.local/bin"; [ "$3" = 0 ] || ! command -v branchkit >/dev/null || branchkit hook post-checkout "$@" || true)`.
- The hook also works in Git apps that don't have your shell's `PATH`: it remembers where the program is, or for
  [the version for Node](#the-version-for-node) which Node it was installed with. When you removed that one, run `hook install` again.
- **A running app has to start again** after a switch. Many apps read the env file again and still keep their connections
  to the old database. `run` stops the app and starts it again; without `run`, do that yourself.
- Without the hook, `run` still starts a command on the right database, and `check` and `status` name the
  settings that lead to another one. `new` or `use-base` then sets them right.
- The main branch always uses the base, and so does a detached HEAD, where the hook leaves the env file as it is and `run`
  leads to the base. `rm` puts a branch back on it.
- The first `new` saves the [setup](#setup) when `init` never did, because the env file no longer always names the base.
- The database goes with the branch: when you rename it, and when you check it out in a worktree. A copy made with
  `git branch -c` does not get it. Once the branch is deleted, `prune` drops the database.
- `promote` compares with the migrations that are committed on the main branch, as the folder has those of your branch.
- One folder uses one database at a time. To work on two branches at once, or to let an agent work beside you, use
  worktrees.

## Install

```bash
curl -fsSL https://branchkit.dev/install.sh | sh
```

Needs macOS 13 or newer, or Linux, with git. [The script](install.sh) downloads the program for your system (34 to 46 MB),
verifies its sha256, puts it at `~/.local/share/branchkit/branchkit` and links
`~/.local/bin/branchkit` to it. It also installs the agent skill and adds `~/.local/bin` to
`PATH`; with `| sh -s -- --cli-only` it leaves those two steps to you. It never uses sudo, and
never replaces a `branchkit` it did not install, such as the one an early build of the desktop
app put there; that one is now called `branchkit-desktop`.

[Bun](https://bun.com), which runs Branchkit, and Postgres' `pg_dump` and `pg_restore` are inside the program, so you need no
Node and no client tools. Alpine Linux and other systems without glibc have no program. There the script installs
[the version for Node](#the-version-for-node).

To read exactly what you run, download it first:

```bash
curl -fsSL https://branchkit.dev/install.sh -o install.sh
less install.sh
sh install.sh
```

The checksum is in the script itself, so it catches a damaged or incomplete download. Both files
come from the same GitHub release, so it can't tell you whether that release can be trusted.

For that, releases after 0.1.0 are signed. GitHub's [`gh`](https://cli.github.com), signed in to
any account, can check that the installed file was built on GitHub from this repository and not
changed since:

```bash
gh attestation verify ~/.local/share/branchkit/branchkit --repo jvandenaardweg/branchkit
```

It proves where the file came from, not that the code in it is safe.

The licenses of what is in the program are beside it, in `LICENSES.txt`.

To install what is in a checkout instead: `node apps/cli/scripts/one-file.mjs` and
`pnpm --filter=@branchkit/cli bundle`, then
`BRANCHKIT_INSTALL_URL="file://$PWD/apps/cli/dist" sh apps/cli/dist/latest/download/install.sh`.

### pg_dump and pg_restore

Building the snapshot, a refresh, a backup and a promote copy a database with `pg_dump` and `pg_restore`,
also when Postgres itself runs in Docker. `new` and `reset` also ask `pg_dump` for base's schema, to see whether it changed
since the snapshot. Without the tools those two still work, with a warning that the data can be older.

The program has its own, which work with Postgres 13 to 19. It writes them to `~/.cache/branchkit/own-tools` when it first
needs them, or to a temporary folder where a sandbox keeps that one closed. It uses the tools on your computer in two cases: for a newer Postgres, and for
a connection that can have to be encrypted, which its own can't do. That is when the connection string or `$PGSSLMODE` asks
for it, or when neither says anything and the server is on another machine: add `sslmode=disable` to the connection string
when plain text is fine there. The version for Node always uses the tools on your computer.

They have to be of the server's major version or a newer one. Several versions can be installed side by side;
Branchkit picks the right one.

- **macOS**: `brew install postgresql@16`. `init` and the interactive view offer to run it.
- **Debian and Ubuntu**: `sudo apt install postgresql-client-16`. When your release doesn't have
  that version, add PostgreSQL's own repository first:

  ```bash
  sudo apt install postgresql-common ca-certificates
  sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh
  ```

- **Anywhere else**: name the folder with the tools in `init`, or set `BRANCHKIT_PG_DIR` to a
  folder that holds them as `16/bin/pg_dump`. Such a folder goes before the program's own tools.

### The version for Node

The same Branchkit as one JavaScript file, `~/.local/share/branchkit/branchkit.cjs`. It is what 0.2.0 and older were, and what
systems without a program get. It needs Node 22 or newer, and [`pg_dump` and `pg_restore`](#pg_dump-and-pg_restore).

`branchkit update` puts the program in its place where there is one. From 0.2.0 or older that takes two updates: the first
one brings the newest version for Node, the second one the program. Running the install script again does it at once.

It runs on the Node that is active in the current folder. Where a project uses one
older than 20, it says so and stops: use a newer one for that command, e.g.
`nvm exec 22 branchkit new`. The licenses of the packages in the file are at its end.

### Updating

`branchkit update` installs the newest version and says what changed since yours, also in the versions
that you skip. `branchkit update --check` only shows that. When something no longer works as it did, `update` shows
what and asks first; off a terminal, or with `--json`, it then refuses without `--yes`. In the interactive
view, `v` does the same when there is a newer one: it shows the changes and always asks.
`branchkit changelog` shows again what the last update brought, and `branchkit changelog 0.1.1` everything since 0.1.1.

The download has to match its checksum and start once before it replaces the installed
file, in one step; the old one stays beside it as `branchkit.previous` (`branchkit.previous.cjs` for Node). The agent skill
is updated along, unless you changed it. A `branchkit` that `install.sh` did not install is
left to whatever did.

To know about a new version, Branchkit asks for one small file (`latest.json`) once a
day (or an hour later when there was no answer), while a command of yours runs, and sends nothing about you or your project. There is no background
process: a command that is done sooner waits for the answer, for 1 second at most. When there is a newer version, one command
a day ends with a few lines on stderr that say how much changed.

Coding agents get one line of their own, also with `--json`: the skill has them tell you about it when they are done, and update
only on your yes. In the day after an update that breaks something, every session of Claude Code, Codex, GitHub Copilot and
OpenCode hears that once too, since it can still work from the old skill. Of other agents, which don't say which session
runs a command, only the first one does. Scripts, CI, `branchkit run`, `branchkit feedback` and the git hook never look and never say
anything. `BRANCHKIT_NO_UPDATE_CHECK=1` turns all of this off.

### Uninstall

Drop what Branchkit made first: `branchkit rm` in each worktree, then `branchkit prune`, and what
that leaves alone from the interactive view. In each repo where you ran `branchkit hook install`, also run `branchkit hook remove`,
or git prints an error at every switch. Then, with your own names, remove the snapshot and the files:

```bash
psql -d postgres -c 'DROP DATABASE shop_snapshot'
psql -d shop_dev -c 'DROP FUNCTION IF EXISTS pg_catalog.branchkit_count'
psql -d postgres -c 'DROP ROLE IF EXISTS branchkit_counter'
rm -f .git/branchkit.json .git/branchkit-repo-id   # in the primary checkout of each repo
rm -r ~/.local/bin/branchkit ~/.local/share/branchkit ~/.cache/branchkit
rm -r ~/.claude/skills/branchkit
rm -rf ~/.agents/skills/branchkit ~/.codex/skills/branchkit ~/.config/opencode/skills/branchkit
```

What you said yes to in `init` stays until you remove it: the `Bash(branchkit …)` rules in
`~/.claude/settings.json` and the note in `AGENTS.md` or `CLAUDE.md`. So does the `PATH` line that
the installer put in your shell's startup file.

### Releasing

Merging the release-please pull request tags `vX.Y.Z` and runs `release-cli.yml`, which
attaches seven files to that GitHub Release: a program for each of the four systems (`branchkit-<system>.tar.gz`), `branchkit.cjs`,
`install.sh` and `latest.json` (the version, the checksums, its notes and the changelog). `branchkit.cjs` has to stay:
`branchkit update` in 0.2.0 and older knows no other file. The bundle script writes the version and checksums into
`install.sh`. `build-cli.yml` builds it all, and does that for every change to the CLI, with the tests on each system.
Pull requests leave out the ones on Apple silicon, as GitHub often has no such Mac free: those run on `main` and for a release.
A job that got no computer is started again by `restart-lost-jobs.yml`.
The programs for the Mac are not signed by Apple, which only matters for a file that a browser downloads. `https://branchkit.dev/install.sh` redirects to the
latest `install.sh`, so the website must be live for the install line to work. The version is the CLI's: commits that only touch
the desktop app, its UI package or the website release nothing.

## JSON output

With `--json`, stdout is exactly one JSON object, and what goes on meanwhile is on stderr. Only `run`, `skill`, `--help` and
`--version` print text, and `--version` names your system too on a terminal, but prints only the number to a script.
`database` is the name of the database the command is about, or null where it says so below. A command
that got nowhere prints `{error, code, refused}`: why, [one of these codes](#error-codes) for a script to go by, and whether it
refused (exit 2) or failed (exit 1).

- `new` → `{database, url, envFile, created, changed, left, from, description, snapshot, dropped: [{name, checkpoints}], leftOver: [{name, dropsAt}]}`:
  `created` is false when the database was already there; `left` has the settings in files that could not be changed, and the file
  that overrides each. `leftOver` has the databases whose worktree or branch is gone, and when `new` drops each: null when only
  `prune` does. `dropped` are the ones that it dropped now. `description` is
  what `--about` recorded, and null without it.
- `describe` → `{database, description}`: `description` is null once it was taken away.
- `reset` → `{database, url, envFile, changed, left, snapshot}`; `use-base` → `{database, changed, left}`.
- `status` → `{state, database, base, branch, about: {source, text, number}, worktree, from, clonedAt, migrations, uncheckedMigrations, checkpoints: [{name, savedAt}], settings, sharedIds, apps}`:
  `about` is as in `ls`, and null without a database of its own. `migrations` are those of `database`: null without a migration tool, and for the base also while the primary checkout is not on the main branch.
  `sharedIds` is false when the database gives out [ids](../../docs/merge.md#share-ids-between-branches) by itself, and null without a database of its own or
  when that has no counters. `state` is `own`, `base` (the user chose the base), `undecided` (nobody chose yet; `database` is null) or `primary` (the primary
  checkout, on the base); `uncheckedMigrations` are migration folders that `migrations` says nothing about, and with one of those
  `promote` refuses; `settings` and `apps` are what `check` finds (`apps`: null when that can't be seen). `worktree` is null for a branch that no folder has checked out.
- `check` → `{state, database, wrong, clients, settings: [{key, file, database, branch}]}`: `database` is the one that this
  worktree should use; `settings` are those in env files that lead to another one, and `branch` whose that is.
- `env` → `{database, env}`: `database` is null in a primary checkout that works on the base.
- `diff` → `{database, base, branch, migrations, schema: {tables, enums}, data: {computedAt, tables, totals}, notCompared}`: `added` is
  only in this branch, `removed` only in the base (`counts: null`: the table differs, but its rows can't be counted).
  `notCompared` names what it does not look at, such as views.
  `diff <table>` → `{database, base, branch, migrations, schema, data, rows: [{change, pk, columns}]}`, up to 1,000 of each kind.
  `diff <table> <id>` → `{database, base, branch, table, row: {pk, base, branch}}`, `null` for a side without the row.
- `merge` and `sync` → `{merged, plan, from, into, tables, conflicts, stayed, heldBack, warnings}`, also on the exit 2 of an open conflict:
  `from` and `into` are databases, `tables` counts what was `inserted`, `updated` and `deleted` in each. An open conflict has
  a `take` and `choices`, for `--take <take>=<side>`. With one side in `choices`, that side leaves the row out. `kind` and `because`
  say what clashes, and a `kind` with `replaced-` that the base was replaced since. `values` has the row as it was (`start`), and as
  it is in the `base` and in the `branch`. `stayed` has the rows that did not come over and the `reason`, with `isNew: false`
  for one that is in both databases and whose change stayed behind. `plan` is the code for `--plan`, and null once it is merged.
  `merge --undo` and `sync --undo` → `{undone, from, into, tables}`.
  `merge --list` and `sync --list` → `{merges: [{from, into, mergedAt, tables}]}`, the newest first, in both directions.
- `promote` → `{database, base, backup, diff}`: `diff.data.totals.baseRowsLost` counts the base rows that are now only in
  the backup; `diff` is null when the comparison failed.
  `promote --undo` → `{undone, base, restored, backup}`: `restored` is the backup that was put back, and `backup` what the base was until then.
- `checkpoint save`, `checkpoint restore` and `checkpoint rm` → `{database, checkpoint}`;
  `checkpoint ls` → `{database, checkpoints: [{name, savedAt}]}`: `database` is null when this checkout has none of its own.
- `protect` and `unprotect` → `{database, pinned}`: `pinned` is true for a protected database, as in `ls`.
- `rm` → `{database, dropped, checkpoints}`: `dropped` is false when there was none, and `database` then null.
- `prune` → `{orphans, dropped: [{name, checkpoints}], skipped: [{name, reason, message}], failed: [{name, error, code}]}`: `leftBehind` of
  an orphan counts its rows that the last merge into the base left behind, which are nowhere else. `skipped` has what was left alone, and with the `reason` `switched` only a `prune` with its name drops it.
- `ls` and `tree` → `{databases, startCopies, worktrees: [{path, branch, database, usesBase, about: {source, text, number}}]}`: `databases` is a flat list with every
  database, also the snapshot, and `role` says what each is: `base`, `branch`, `checkpoint`, `backup` or `snapshot`. `from` is the one it was copied from,
  and `parent` the one it is under, which differs once the source has been dropped. `startCopies` has the older copies of the base
  that a merge or `promote --undo` still needs, and `usedBy` which databases began with one. `worktrees` has every linked worktree: `database: null` with
  `usesBase: false` is one whose user has not chosen yet. `orphan: true`: its worktree or branch is
  gone for certain. `doubt: {reason, message}`: no worktree here uses it, but another clone may, or with the `reason`
  `switched` the worktree that made it, which is on another branch now that its own was deleted.
  `about` is [what the branch is about](#what-a-branch-is-about), here and in each of `databases`, or null. Its `source` is `description`, `pull_request`, `migration` or
  `commit`, and `number` that of the pull request, such as `#12`. With words to look for, only what has them is listed, and each of
  `databases` has `found`: the commits, titles and migrations that have a word which its name and `about` don't have.
- `update` → `{from, to, updated, changes: [{version, date, breaking, sections}], notes}`, also on the exit 2 of a version
  that breaks something: `updated` is false until it is installed, `sections` has lists of changes by their heading.
  `changelog` → `{from, to, changes: [{version, date, breaking, sections}]}`: `from` is the version you named, else the one
  before the last update, or null when that is not known: `changes` then has the installed version only.
- `config` → the setup in use, each value with its `source` (`saved`, `project` for `branchkit.json`, `flag`, `env`, `dotenv`, `detected`, `found`,
  `own`, `default`), among them `sharedIds` and `autoPrune`, and `merge: {skip}`, what every `merge` goes by, of which `projectMerge` is
  from `branchkit.json`. `problem` says why a file can't be read, and `warnings` what in `branchkit.json` does nothing; it needs no server and never contains the connection string. `init` → `{base, envFile, envKey, file, snapshotBuilt}`.

### Error codes

An error can get another text, and its `code` never gets another name or meaning. New ones can be added.
The exit 2 of a conflict in a merge, or of an update that breaks something, is a result and not an error: see `merge` and `update` above.

| Code | What it means |
|---|---|
| `USAGE` | The command line lacks something, or has what doesn't go together. |
| `NEEDS_YES` | It asks first, and nobody can answer. Pass `--yes` once the user has agreed. |
| `UNDECIDED` | This worktree has no database of its own yet, and nobody chose: `new` or `use-base`. |
| `NOT_FOUND` | There is no such table, column, row or conflict. |
| `NOT_CHECKED_OUT` | No folder has that branch checked out, and this needs one. |
| `WRONG_CHECKOUT` | It has to run in another checkout, which the error names. |
| **Your repo and setup** | |
| `NO_REPOSITORY` | This folder is not in a git repository. |
| `DETACHED_HEAD` | A branch has to be checked out for this. |
| `NO_MAIN_BRANCH` | git doesn't say which branch is the main one. |
| `NO_SETUP`, `BAD_SETUP` | There is no saved setup to change, or it can't be read. `init` makes a new one. |
| `BAD_PROJECT_FILE` | The project's [`branchkit.json`](#settings-for-your-team) has something that can't be used, or `config share` would put that in it. |
| `SET_BY_PROJECT` | The project's `branchkit.json` says so, and only a change of that file changes it. |
| `NOTHING_TO_SHARE` | The project's `branchkit.json` already has what `config share` would put in it, or your setup has nothing for it. |
| `BAD_ENV_FILE` | The connection string can't go into that env file. |
| `GIT_CONFIG`, `GIT_HOOK` | git's config can't be written, or the hook can't be added or taken out. |
| **Your Postgres** | |
| `NO_CONNECTION_STRING`, `BAD_CONNECTION_STRING` | There is none, packages name several databases, or it can't be used as it is. |
| `REMOTE_SERVER` | It is not a server on this computer: see `--allow-remote`. |
| `UNREACHABLE_SERVER` | Nothing answers there. |
| `NO_BASE`, `BAD_BASE` | The connection string leads to a database that doesn't exist, or to one that can't be the base. |
| `NO_PG_TOOLS`, `PG_TOOLS_FAILED` | There is no `pg_dump` and `pg_restore` for this server, or one of them stopped. |
| `MISSING_RIGHTS` | The user of the connection string may not do this. |
| `POSTGRES_ERROR` | Postgres refused something. The error is what it said. |
| **Databases** | |
| `NO_DATABASE` | This checkout or that branch has no database, or it is gone. |
| `PRIMARY_CHECKOUT` | This checkout works on the base, so it has no database of its own for this. |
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
| `MIGRATIONS_AHEAD` | The branch's database has migrations that the main checkout lacks. |
| `MIGRATIONS_BEHIND` | The main checkout has migrations that the branch's database lacks. |
| `MIGRATIONS_PENDING` | Not all migrations of the checkout were run on its database. |
| `MAIN_BEHIND_ORIGIN` | The main checkout has to be pulled first. |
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

## Agent skill

`branchkit skill` prints a `SKILL.md` that teaches a coding agent the CLI: ask the user
"a branched database, or the shared one?" once the work turns out to touch the database, take
a branched one when nobody can answer, start everything on that database with `run`, checkpoint before a risky change, and show
you what a merge, a promote or a drop would do before it passes `--yes`. It is short on purpose: for the rest it relies on
`--help` and on what each message says. An agent decides by itself when to load a skill, so it can miss the question; `run`
refusing is the second chance. `init` offers to install it, and with it to let Claude Code
run `new`, `use-base`, `env`, `status`, `check`, `diff`, `ls`, `tree`, `checkpoint ls`, `changelog` and
`update --check` without asking, bare or with `--json`, by rules in `~/.claude/settings.json`. Other flags still ask, since
`--url` or `--worktree` would point a command elsewhere, and so do `run`, which starts any
command, and everything that drops or replaces data. The exception is `new` once you turned on that it [drops left-over
databases](#left-over-databases). The same yes puts a
short note in the project's `AGENTS.md` or `CLAUDE.md`, which agents read in every session,
so they ask about the database even when they skip the skill. Both files are committed, so
the note reaches your team; a repo with neither gets an `AGENTS.md` and a `CLAUDE.md` that
imports it. `branchkit skill install` writes it to `~/.claude/skills/branchkit/` and links
that directory into `~/.agents/skills/`, which Codex, OpenCode, Grok Build, Antigravity and
GitHub Copilot read, and into Codex's and OpenCode's own skill directories when those tools
are installed. The skill is baked into the bundle, so it always matches the installed CLI.
`npx skills add jvandenaardweg/branchkit` installs the newest one from GitHub instead, which can
name commands that your version does not have yet. Update that one with `npx skills update branchkit`:
`branchkit update` may leave it as it is.

**In a sandbox.** Some agents run commands where they can't reach the network, and then not your local Postgres
either. Branchkit says so when that is why it can't connect. Let the agent run it outside its sandbox, or let the
sandbox connect. In Codex that is a setting in `~/.codex/config.toml`:

```toml
[sandbox_workspace_write]
network_access = true
```

Or hand the whole setup to your agent:

```text
Install the branchkit CLI with
`curl -fsSL https://branchkit.dev/install.sh | sh`,
then run `branchkit skill` and follow it whenever work touches the database.
If this project uses Postgres, offer to give this branch its own copy now.
```

## How it works

All databases live on one local Postgres server, and their names derive from your base database:

| Role | Name pattern | Purpose |
|---|---|---|
| **base** | `shop_dev` | Your live dev database. Only a promote, or restoring a backup, replaces it; a merge writes rows to it. |
| **snapshot** | `shop_snapshot` | Idle copy of base; exists only to be cloned. |
| **branch database** | `shop_dev_<branch-slug>` | A worktree's own live database. |
| **backup** | `shop_dev_bak_<timestamp>` | Safety copy of base, also made before every promote. |
| **checkpoint** | `ckpt_<database>_<name>` | A save point of a branch database. |

A branch's slug is its name in lower case, with an underscore for everything that is not a letter or digit. Postgres allows
63 characters in a name. When a branch is too long for that, its slug is cut and ends in a short code, so that two long
names that start the same still get a database each. Two branches can also make exactly the same name, such as `fix/tax`
and `fix-tax`. Then the second one is refused, and the database of the first stays as it is.

```mermaid
flowchart LR
    base["base<br/>live dev DB"]
    snap["snapshot<br/>idle · zero connections"]

    subgraph worktrees [branch databases]
        direction TB
        c1["shop_dev_feature"]
        c2["shop_dev_hotfix"]
        c3["shop_dev_…"]
    end

    base -- "changed rows only<br/>(base stays in use)" --> snap
    snap == "CREATE DATABASE … TEMPLATE snapshot<br/>(near-instant clone)" ==> c1
    snap ==> c2
    snap ==> c3
```

- **Cloning is a template copy**: `CREATE DATABASE … TEMPLATE snapshot`, not a
  `pg_dump`/`pg_restore` per branch. On Postgres 18 and later, on a disk that can share files
  between copies (APFS, XFS, Btrfs), the copy shares its files with the original: it takes no
  extra space at first, and grows with what you change. Elsewhere it copies the whole database,
  so a small one takes a moment and a large one takes longer.
- **Why the snapshot, not base?** `TEMPLATE` needs a template with **zero connections**. Your
  dev server is always attached to base, so the snapshot is kept idle for exactly this, and
  every clone brings it up to date first.
- **Provenance lives in the databases**, as a JSON `COMMENT ON DATABASE`. There is no datastore:
  what you see is read live from git and Postgres.

## Migrations

Branchkit never writes DDL, and it never runs your ORM's migrations for you. `diff` shows how two
schemas differ, but the migration that brings them together is your ORM's.
Prisma (7 and 8, also a project that is moving between them) and Drizzle are detected
automatically: `branchkit ls` then shows for each branch database whether its migrations are in
sync with your primary checkout, ahead of it, behind it, or not applied yet. For the base it only says so when a migration of your
main branch was not run on it (`pending`), or when it has one that isn't on main, and only while your primary checkout is on the main branch. Any other stack gets
branching without that status.

On a shared database, one branch's migrations change the schema and the migration history for every
other branch. Prisma 7 then reports **drift** and wants a **reset**, which wipes your local data.
Prisma 8 has no reset, but won't migrate until the other branch's changes are undone, with the data
in them.

> **Note:** your Prisma datasource or `drizzle.config.ts` must read the connection from env (e.g.
> `process.env.DATABASE_URL`). A hardcoded URL bypasses the connection Branchkit sets.

## Compared with other tools

Many tools can give a branch its own database. Branchkit also shows whether that branch's migrations
match main, and checks which database your running app really uses.

| Capability | Cloud branching | Other local tools | **Branchkit** |
|---|---|---|---|
| Shows whether a branch's migrations match main | ⚠️ often a schema diff instead | ⚠️ rarely | ✓ for Prisma and Drizzle |
| Checks which database a running app uses | ⚠️ rarely | ⚠️ some check the env file, not the app | ✓ `branchkit check`, within its [limits](#known-limits) |
| A branch starts with your real data | ⚠️ many copy it, others start empty or from a seed | ⚠️ many copy it, others start from a seed | ✓ as of now |
| A live database per branch, all at once | ✓ | ⚠️ many do, others swap one in at a time | ✓ one per worktree |
| Your ORM's own migrations run unchanged | ✓ | ✓ with most | ✓ |
| Fast and small with a large database | ✓ often copy-on-write | ⚠️ depends on the tool and file system | ⚠️ on Postgres 18 and later with APFS, XFS or Btrfs; elsewhere a full copy per branch, so time and disk use grow with it |
| Runs on the local Postgres you already have | ✗ a hosted service with an account | ⚠️ many do, others need a container, a proxy or a certain file system | ✓ |
| Branches your team can reach | ✓ | ⚠️ usually not | ✗ local development only |

Legend: ✓ yes · ⚠️ partly, or only some tools · ✗ no. Spot an inaccuracy? Please
[open an issue](https://github.com/jvandenaardweg/branchkit/issues).

## How it resolves everything

- **Repo** — git, from the worktree.
- **Connection** — `--url` → the setup saved by `init` → `$DATABASE_URL` → `DATABASE_URL`, or the variable that `init` saved or
  [`branchkit.json`](#settings-for-your-team) names, in an env file of the primary checkout: the one that `branchkit.json` names, or else
  `.env`, `.env.local`, `.env.development.local`, `.env.development` or `.envrc`. A `$DATABASE_URL` that
  names a branch database is passed over. When none of these say it, the env files of the packages in a monorepo do, as long as
  they all name the same database. With several, `branchkit init` lists them to choose from.
  The database in that URL is the base.
- **Names** — `defaultNamingForBase` in core (`shop_dev` → `shop_snapshot`, `shop_dev_<branch>`).
- **pg_dump / pg_restore** — `$BRANCHKIT_PG_DIR`, else the folder saved by `init`, those inside the program, and every install it finds (`PATH`,
  Homebrew `postgresql@N` and `libpq`, Postgres.app, Debian/RHEL layouts), using the one
  of the server's major, or else the next newer one. Snapshot builds, refreshes, backups and promotes need them.

## Run it

```bash
pnpm --filter=@branchkit/cli exec tsx src/index.ts ls --worktree <path>
pnpm --filter=@branchkit/cli test        # real Postgres via testcontainers + real git worktrees
pnpm --filter=@branchkit/cli test:e2e    # typed in a shell and a terminal, with the real Prisma and Drizzle
pnpm --filter=@branchkit/cli bundle      # dist/, laid out as it is served, smoke-tested
```

### Build the program

```bash
node apps/cli/scripts/one-file.mjs       # apps/cli/out/<system>/branchkit, for this computer
BRANCHKIT_BIN="$PWD/apps/cli/out/darwin-arm64/branchkit" BRANCHKIT_TEST_PG=16 \
  pnpm --filter=@branchkit/cli exec vitest run integration     # the tests on a real Postgres, with that program
```

The first build also makes `pg_dump` and `pg_restore`, from PostgreSQL's source ([pg-tools.sh](scripts/pg-tools.sh)): that takes
half a minute and needs Xcode's command line tools on a Mac, or Docker for Linux. `bundle` adds every program that is in `out/`
to `dist/`.

## Known limits

- **Local development only**, on macOS and Linux, with PostgreSQL 13 or newer and a role that can
  `CREATE DATABASE`. It is not for production.
- **Checkpoints and forks disconnect the source database's clients** for the instant of
  the copy (`CREATE DATABASE … TEMPLATE` needs it connection-free). An app that doesn't handle a dropped connection
  stops then, such as one with a `pg.Pool` without an `error` listener. A client that
  connects right then is disconnected too. If Postgres refuses the copy all the same, nothing has changed: try again.
- **A branch gets the waiting jobs too**, when your app keeps its queue in Postgres. A worker on the branch can then do them
  a second time. [Keep jobs from running twice](../../docs/commands.md#keep-jobs-from-running-twice) says how to prevent that.
- **A reset or a restore needs room for both copies for a moment.** The new copy is finished before
  the old database goes, so when it fails, the database is still as it was. Copies that share files take no room.
- **Without worktrees, an app has to start again after a switch.** [`run` does that for you](#branches-without-worktrees); an app
  started in another way keeps its connections to the database of the branch you left.
- **The desktop app does not know about checkpoints.** They sit outside its catalog
  patterns, so it never lists or sweeps them — and never cleans them up either: dropping
  a branch in the app (or deleting the project) leaves its `ckpt_…` databases behind.
- **An encrypted connection, a Postgres after 19 and [the version for Node](#the-version-for-node) need client tools** on
  the computer, of the server's major version or a newer one. Without them the commands that dump refuse up front with the fix.
  The interactive view warns on start and installs them with Homebrew on `i`.
- **`check` sees open connections only**, so a quick migration command can slip past it;
  start those with `run`. On macOS it needs `lsof`. It can't trace unix sockets or apps
  that run in containers. When Postgres itself runs in a container, the server does not see which
  local process a connection belongs to: with several databases in use, `check` can only
  tell for apps started with `run`, and says so otherwise.
- **`run` overrides test settings too.** Real variables beat `.env.test`; it warns when that
  names another database. In a package whose own env file sets the variable to another
  database, `run` leaves it alone and says so.
- **Not here yet**: backups as a verb (the interactive view has them), agent hooks, custom
  naming, shadow DB, expiry (`--delete-after`). The desktop app's own CLI, `branchkit-desktop`, has most of these.
