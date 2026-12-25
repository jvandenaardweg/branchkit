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
branchkit new --from add-sale    # in another worktree: fork that branch's data
branchkit tree                   # what exists, what came from what, and where it is
branchkit diff                   # which tables differ from the base; then: diff products, diff products 1042
branchkit diff add-sale          # in the primary checkout: the same for that branch
branchkit reset                  # fresh clone of the snapshot
branchkit merge main             # bring what the base got in the meantime into this database
branchkit merge add-sale         # in the primary checkout: bring what that branch changed into the base
branchkit promote                # make this database the new base, once its migrations are on main
branchkit rm                     # drop the database and its checkpoints
```

| Verb | What it does | Destructive |
|---|---|---|
| `init` | Guided setup: base database, env file, variable, first snapshot. | no |
| `new` | Clone the snapshot into this worktree's database if it is missing; point the worktree's env files to it: settings that led to the base in place, a `.env` that git ignores included, and its URL in `.env.local` (unless the worktree has another one or the setup names it). In the primary checkout: a database for the branch it is on. | no |
| `use-base` | Keep this worktree on the shared base, and remember that. In the primary checkout there is nothing to remember: a branch without a database of its own uses the base there. | no |
| `run -- <command>` | Run a command with every variable that leads to the base leading to the database this worktree uses; asks first while that is undecided. In the primary checkout it starts the command again when you switch to a branch with another database. | no |
| `env` | Print those variables for a shell. | no |
| `status` | The database this worktree uses: what it was copied from and when, its migration state, the app that is connected to it, and its checkpoints. Says so when nothing was chosen yet. | no |
| `check` | Ask Postgres which database the apps running in this worktree really use. | no |
| `diff`, `diff <table>`, `diff <table> <id>` | Compare this database with the base: which tables differ, what differs in one table, or in one row. In the primary checkout, name the branch first: `diff <branch> <table>`. | no |
| `merge <branch>` in the primary checkout, `merge main` in a worktree | Experimental. Bring over the rows that one side changed since the branch began, and keep the other side's. `--dry-run` only shows them, `--undo` takes the last merge back. | yes |
| `new --from <branch>` | Fork: clone another branch's database instead of the snapshot. That closes the connections to it for a moment. | no |
| `checkpoint save <name>` | Save point of this database, kept beside it. | no |
| `checkpoint restore <name>` | Roll this database back to a save point, in place. | yes |
| `checkpoint rm <name>` | Drop a save point. | yes |
| `new --fresh`, `reset --fresh` | Rebuild the snapshot from base in full first, instead of copying only what changed. | — |
| `reset` | Replace this database with a fresh clone of the snapshot. | yes |
| `promote` | Replace the base with a copy of this database, after a backup of the base. Shows what the base would lose first. | yes |
| `rm` | Drop this database and its checkpoints. | yes |
| `prune [database…]` | List the branch databases whose worktree or branch is gone, and drop them, or only the named ones, with their checkpoints after a yes. `--dry-run` only lists them. | yes |
| `tree` | Every database of the project under the one it came from, with its worktree, size and migration state. A worktree without a database of its own is a row under the base: `uses base` once it chose that, `not chosen yet` until then. | no |
| `ls`, `checkpoint ls` | List branch databases (and the worktrees that have none) / this database's checkpoints. | no |
| `hook install`, `hook remove` | Add a git hook that points the env file of the primary checkout to the right database when you switch branches, or take it out again. | no |
| `update` | Install the newest Branchkit and show what changed. `--check` shows what changed without installing it. | no |
| `changelog [version]` | What the last update brought, or what changed in every version after the one you name. | no |
| `feedback [message]` | Write a GitHub issue about Branchkit and open it in your browser. Branchkit itself sends nothing: you see the whole text first, and submit it on GitHub yourself. It holds what you typed and the versions of Branchkit, Node, your system and Postgres. | no |
| `config` | The setup every command uses and where each value comes from (saved, a flag, `$DATABASE_URL`, an env file, detected). Works with the server down, never prints the connection string. Also what `merge` remembers of `--skip` and `--ref`, which `--forget <table or column>` takes back. `--shared-ids on` has new branch databases take their [ids](#ids-of-new-rows) from the base, which is experimental. | no |

### If you know git

A command has git's name where it does to your data what git does to your code, and its own name elsewhere:

| git | Branchkit | |
|---|---|---|
| `git worktree add`, `git checkout -b` | `new` | Run it in the new worktree, or on the new branch. Git makes the branch, Branchkit its database. |
| `git status` | `status` | |
| `git diff main` | `diff`, `diff main` | In the primary checkout: `diff <branch>`. |
| `git merge <branch>` | `merge <branch>` | It goes into the database of the checkout you run it in. `merge --undo` takes it back. |
| `git stash`, `git commit` | `checkpoint save <name>` | A database has no history: only a checkpoint can bring back what was in it. |
| `git restore`, `git stash apply` | `checkpoint restore <name>` | |
| `git reset --hard main` | `reset` | You get the base's data as it is now, not as it was when the branch began. |
| `git branch`, `git log --graph` | `ls`, `tree` | |
| `git branch -D` | `rm` | It drops the database of the checkout you are in. The branch itself stays. |
| `git worktree prune` | `prune` | It drops the databases of worktrees and branches that are gone. |
| `git config` | `config` | It shows the setup, and `init` changes it. `--forget` only ends a flag that `merge` remembers, and `--shared-ids` is only about new branch databases. |

Only `diff`, `merge` and `new --from` take the name of a branch. The other commands for one database use that of
the worktree they run in, or of `--worktree <path>`. Type a word of git that is not a command here, such as
`branchkit checkout`, and it says what to use.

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
since the URL carries a password. For an env file git would pick up, it offers to add a
line to `.git/info/exclude`. After a switch of env file or variable, the worktrees still
have their URL where it was written before: it offers to move it, which writes the new line
in each worktree first and then removes the old one (and a file that held nothing else).
It asks at the switch only, so a no leaves the old lines to you.
A variable that another env file still sets is left, since `new` would write it back, and so
is a line that leads to another database. When the server's `pg_dump`/`pg_restore` are missing it
offers to install them with Homebrew or to use a folder you name. When the base has ids that count up, it asks once whether branches
should [share them](#ids-of-new-rows), which is experimental and off without a yes. Then it builds the first
snapshot, so the first `new` is fast. Bare `branchkit` starts with this setup in a repo
that has none saved; `q` skips it and opens the tree with what was detected. After a setup the
tree opens on the first worktree that still has to choose, where `n` gives it its database: that
is the whole first run. `branchkit init` itself ends with the next step for the branch or worktree you are in. While there is no branch database yet, the tree says how to get one.

The setup is saved in `.git/branchkit.json` (readable by you alone): shared by every
worktree, never committed. `branchkit config` shows it, with where each value comes from. Run
`init` again to change it, or delete the file to go back to detection. Every other verb works
without it. `new` and `use-base` save it too when you give them a `--url` that no env file here has, as the next command
could not find the base without it.

Off a terminal, or with `--json` or `--yes`, it asks nothing: it takes `--url`,
`--env-path`, `--env-key` and `--no-snapshot`, detects the rest, and exits 2 without
saving when something can't be used. It never edits a worktree's env file: after a switch
of env file or variable it names the lines that stay, on stderr: `new` in a worktree writes
the new line, and the old one is yours to remove.

## Interactive view

Run **`branchkit`** with no verb on a terminal to get `tree` as a full-screen view you
move through (↑/↓ or j/k) and act on. The footer lists the keys the selected row offers:

| Row | Keys |
|---|---|
| base | `c` copy its connection string · `b` back up |
| snapshot | `r` refresh from base |
| backup | `r` restore over base · `d` drop |
| branch database | `enter` compare with base · `c` copy its connection string · `e` write it into its worktree's env file · `s` save a checkpoint · `f` fork it into this worktree · `r` reset · `b` promote to base · `p` pin/unpin · `d` drop (with its checkpoints) |
| checkpoint | `r` roll its database back to it · `d` drop |
| worktree without a database | `n` give it its own database · `u` use the shared base, while it has not chosen · on the base: `c` copy the base's connection string · `e` write it into the worktree's env file |
| any other row | `n` create this worktree's database, or that of the branch in the primary checkout, while it has none |

`enter` on a branch opens the comparison with the base: the tables that differ. `enter` on a table
shows its columns and rows that differ, `enter` on a row its old and new values, and `Esc` goes back
a step.

A panel under the tree shows the selected row in full: a database's connection string
(password included — these are local dev databases), its worktree, whether that
worktree's env file points at it, where it came from, its migration state and
checkpoints. Actions run in the background, their progress in one fixed place under
the shortcuts — a line per running action: the current step, a progress bar for
dump/restore copies and the elapsed time, with the outcome below — while you keep moving around,
copying and acting on other databases — only the actions that would touch a database the
running one holds are locked (dimmed) until it finishes. `q` does not quit while
an action runs; `ctrl+c` does, and a clone it can't stop halfway is finished first.

`e` writes the same file `new` does: the one saved by `init`, else the worktree's `.env.development.local`,
`.env.local` or `.envrc`, whichever exists first, else a new `.env.local` — never a
plain `.env`, which projects often commit. `c` uses `pbcopy`/`clip`/`wl-copy`/`xclip`/`xsel`,
falling back to the terminal's own clipboard (OSC 52), which also works over SSH. Every
destructive key asks `[y/N]` first. `?` lists the view's own keys, `ctrl+r` reads the
databases again after something else changed them, `Esc` backs out of a question, and
`q` quits. Off a terminal, or with `--json`, bare `branchkit`
prints the plain `tree`, so scripts and agents see no change.

## Optional, and your choice

A worktree gets its own database when you say so. Often you only find out halfway that a
branch needs one, so nothing creates it in advance, and `branchkit new` works at any moment.
Until you choose, `run` asks on a terminal: its own database, the shared base from now on, or
"Not now", where the cursor starts: the base this once, and the same question next time.
Off a terminal, `run`, `env` and `check` exit 2 and say which question to put to the user,
which is what an agent sees. An agent that works while you are away is told to run `branchkit new`, not to
pick the shared base for you, and to say so in its report. `branchkit use-base` is the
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

An env file that Branchkit makes is readable for you only. One that is there keeps its permissions.

An override only helps an app that reads `.env.local`. Plain `dotenv`, which Prisma 7
recommends, reads only `.env`. `new` says when that can matter, and `run` settles it:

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
copy of its own when it still shares one. `tree` names these copies and counts them in its total.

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

- In the primary checkout, which works on the base itself, name the branch first, as with `merge`:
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
  order of an enum's values and a second index that is the same as another.
- It exits 0 whether or not something differs. `--json` has the same three steps, with up to 1,000 rows
  of each kind for a table, and long values in full for a row. Only a row has values in it.

**`merge` brings over what changed, and keeps the rest.** As with git, it goes into the checkout it runs
in: `branchkit merge feature/coupons` in the primary checkout writes the branch's changes to the base, and
`branchkit merge main` in a worktree brings the base's changes into the branch. It compares both
databases with the data the branch began with, so it knows which side changed a row, and in which columns.

**This is experimental.** When only one branch has data to keep, `promote` is the simple way: a copy of that branch's
database replaces the base. With several branches, the second `promote` replaces what the first one brought in, and that is what
`merge` is for.

```text
$ branchkit merge feature/coupons
shop_dev_feature_coupons into shop_dev: nothing is merged yet

  TABLE     ROWS
  coupons   3 new
  products  1 new · 2 changed

1 conflict. Merge again and say which side wins:

  products 1042: both changed it
    COLUMN  BEFORE  BASE   BRANCH
    price   12.00   13.00  15.00
    --take products:1042=base  or  --take products:1042=branch

  For a whole table: --take products=base. For everything: --take base, or --take branch

1 new row stays in shop_dev_feature_coupons: an id never changes, and shop_dev gave out the number already
  products 1047  its number is taken
```

- **Two changes to one row go together** when they are in different columns. In the same column they are
  a conflict, and nothing is written until `--take` settles every one. In a column like `updated_at`
  the later time wins.
- **An id never changes.** When both sides gave the same number to a new row, the row that would come over
  stays behind, together with the new rows that point at it or that it points at. It is listed each time, and stays
  where it is. Two new rows with the same number and the same values are one row, unless something else that is new
  points at them. Tables with uuids don't have this.
- **Run `branchkit merge main` on a branch before you add rows there.** Its new rows then get ids after those of the
  base, so they can come over, as long as the base gets no new rows in the same tables before that. For branches that work side by
  side, there is an experimental setting that gives every new row an id of its own: see [Ids of new rows](#ids-of-new-rows).
- **What stays behind is only in the branch**, and `rm`, `prune` and `reset` warn about that before they drop it. The same
  goes for a row that you left out with `--take`, because the base has another one with the same email for example. The
  branch keeps it as it is, also when it gets the base's changes. It comes over by itself once nothing is in its way.
- **A fork made before its parent was merged** doesn't know that the base has the parent's new rows now. One that is the
  same in both is one row, but one that either side changed since stays behind, as if its number was taken. The same goes
  for a checkpoint of before a merge, once it is restored.
- **A column that holds an id without a foreign key** is only a number to Postgres. When it seems to hold the id of a row
  that stays behind, a warning says so before anything is written, and the merge goes on. It goes by names: `product_id`,
  `entity_id` next to an `entity` or `entity_type` that says `product`, or `ownerId` and `created_by`, where it lists each
  table that the id can be of. `--ref activity.product_id=products` tells `merge` what a column is. New rows that point at
  one whose number is taken then stay behind with it. For a row that you left out with `--take`, there is only the warning.
- `--skip audit,sessions` leaves tables alone. Rows that point at a new row in them stay behind too.
  `--skip` and `--ref` are remembered in the saved setup (see [Setup](#setup)): `config` shows them, and
  `config --forget audit` or `config --forget activity.product_id` ends that.
- **Migrations first.** Both databases need the same ones, so merge the code and run them before the data. They
  are then run on the data the branch began with as well, so what a migration changed is not taken for a change
  of yours. A row that a migration added is the same row when it got the same number in both databases. Otherwise
  it is new in both, and a warning says when one of them can have it twice.
- **`drizzle-kit migrate` leaves out a migration that is older than the newest one a database has**, like that of a branch
  whose code you merge second. It doesn't say so. `merge` does, and gives you a command that runs it, for which you need `psql`.
- **When the base was replaced** after the branch was merged into it, by a promote of another branch or by a backup,
  `merge main` does not take over just like that what the base lacks or has other values for: that can be work
  of this branch. Each of those rows is a conflict then, and so is a row that this branch deleted and the base has again.
- It shows what it will do and asks, and then writes everything in one transaction. Apps stay connected. Until
  it is done, their writes to those tables wait.
- `--undo` takes back the last merge into this checkout's database, unless its rows were changed since. It
  works until the next merge or migration of that branch, and not after its `reset`, `rm` or `promote`, or after
  restoring a checkpoint of before the merge.
- A few rules only Postgres itself can check, once the rows are written: a unique index on an expression or on a part
  of the rows, and an exclusion constraint. When the merged rows break one, nothing is changed, and it says which.
- You can merge as often as you like, in both directions: each merge starts where the last one ended.
- It needs a superuser, or from Postgres 15 on a role that got this from one:
  `GRANT SET ON PARAMETER session_replication_role, deadlock_timeout TO <role>`.
- Large objects are not merged. A branch
  database made by an older Branchkit has no record of the data it began with; `reset` gives it one, and drops
  its changes.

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
- **The old base is kept**, as `shop_dev_bak_<timestamp>`. To go back to it, select it in
  `branchkit` and press `r`; `d` drops it when you no longer need it.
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
  and says why, one that is pinned, in use, made or also used in another clone of the repo, or of the branch that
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
- To drop one that it leaves alone, or a checkpoint that stayed behind, select it in `branchkit` and press `d`
  (a pinned one first needs `p`).

Every command takes `--worktree <path>` (default: cwd), `--url`, `--json` and `--yes`.
Destructive commands confirm on a terminal and refuse without `--yes` off one, or with `--json`. Exit
codes: 0 ok, 1 failed, 2 usage error or guard refusal.

With `--json`, stdout is [one JSON object](#json-output).

```text
shop  ·  localhost:5432  ·  PostgreSQL 18  ·  6 databases, 1 checkpoint  ·  2.8 GB

● shop_dev                        412 MB  base · main · ~/code/shop
├─ ◇ shop_dev_bak_20261213120000  412 MB  backup · 2d ago
└─ ◌ shop_snapshot                412 MB  snapshot · refreshed 2h ago
   ├─ ● shop_dev_add_sale         428 MB  add-sale · ~/code/shop-add-sale  ✓ in sync
   │  ├─ ◆ before_migration       428 MB  checkpoint · 14m ago
   │  └─ ● shop_dev_hotfix        428 MB  hotfix · ~/code/shop-hotfix      ▲ 1 not on main  ← here
   └─ ○ shop_dev_old_search       398 MB  no worktree · created 21d ago    orphan
```

`tree` uses the same migration verdicts as the desktop app. A fork whose source was
dropped moves up under the snapshot, marked `forked from …`. An `orphan` is a database whose worktree or branch is
gone for certain, as `prune` judges it. When its branch was deleted while its worktree goes on with another, it says `left over`. One that no worktree here uses, but that may still be in use, says `other clone`
or `unclear`: in `branchkit` its details say why, and so does the question before a drop. Colour is for terminals
only and honours `NO_COLOR`; `--json` prints the rows as a flat list with a `parent` each.

Two guards keep a zero-config tool from surprising you (both exit 2):

- **The main branch has no branch database.** In the primary checkout it works on the base, and so does a
  detached HEAD: `new` and `reset` refuse there.
- **Local Postgres only.** A connection string whose host is not this machine is
  refused; `--allow-remote`, or a yes in `init`'s change menu, accepts one (a container's service name, a dev VM). The
  host and port must be in the URL itself: a string whose `?host=`/`?port=` parameters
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
deletes the token, which is how `tree` and `prune` know the database is an orphan. Databases made before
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

## Ids of new rows

A branch database is a copy, so its counters give new rows the same numbers as the base and the other branches do, and only one
of those rows can be merged. If branches of yours add rows side by side, you can have them take each number from the base's
counter instead. **This is experimental, and off until you turn it on**, with `branchkit config --shared-ids on` or with a yes in
`branchkit init`, which asks once when the base has ids that count up. It is for the branch databases that you make from then on:

```text
branch add-sale   INSERT INTO products …   41
branch new-cart   INSERT INTO products …   42
the base          INSERT INTO products …   43
```

Ids are what they would be if everybody worked in one database, and none is reserved or changed later. This works for every
`serial` and identity column that the base has too, in any app or tool, and needs nothing in your code.

- **What it adds**, once you make the first branch database with it. Two triggers on each of those tables, only in branch
  databases. One function in the base, and one role on the server, `branchkit_counter`, which can call that function and do nothing
  else. Its password is random and kept in its settings, which every role on the server can read: with it somebody can use up
  numbers, but not see or change your data. None of this is in a schema dump or in a migration that Prisma or Drizzle makes, and the triggers are not in the list of `\d`. An insert takes a
  fraction of a millisecond longer, as Postgres asks the base for each number.
- **Rows that a migration adds are the exception.** The same migration gives them the same id in every database, as long as
  nobody added other rows to that table there. That goes for Prisma and Drizzle, and for any tool that changes the schema in the
  same transaction. A migration of another tool that only adds rows is not recognized.
- **Numbers can be left out**, as with any counter in Postgres: those of a branch that you drop are not used again.
- **An insert never fails over this.** When the base can't be asked, the branch gives out its own number. That is also what a table
  does that only the branch has, or that was made again, as `prisma migrate reset` does.
- **`branchkit status` says when a database gives out ids by itself** while the setting is on. It does that when it was made before
  you turned it on, with a role that is no superuser, or on a server without the `dblink` library, which comes with Postgres' own
  extensions. `branchkit reset` makes a new copy that shares its ids.
- **To turn it off**: `branchkit config --shared-ids off`. Branch databases that you make from then on give out ids by themselves.
  [Uninstall](#uninstall) has the commands that remove the function and the role.

## Branches without worktrees

In the primary checkout, the folder you cloned, a branch works on the base until you give it a database of its own:

```bash
git switch -c feature/coupons    # or: git checkout -b feature/coupons
branchkit new                    # a database for this branch, and the env file leads to it
branchkit hook install           # once per clone: the env file follows when you switch branches
branchkit run -- npm run dev     # after a switch it starts again, on the database of that branch
```

- **A switch never makes a database.** Only `new` does, for the branches where you want one. The others use the base.
- **The hook** runs after `git switch` and `git checkout`. It points the env file to the database of the branch you are on
  now, or to the base for a branch without one. It only changes the name of the database in the settings you
  have, works while Postgres is down, and never makes a switch fail.
- With git 2.54 or newer it goes into the git config of your clone and runs beside other hooks, such as Husky's.
  An older git has one file for it: `hook install` adds that when there is none, and otherwise prints the line to add to yours.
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
The programs for the Mac are not signed by Apple, which only matters for a file that a browser downloads. `https://branchkit.dev/install.sh` redirects to the
latest `install.sh`, so the website must be live for the install line to work. The version is the CLI's: commits that only touch
the desktop app, its UI package or the website release nothing.

## JSON output

With `--json`, stdout is exactly one JSON object, and what goes on meanwhile is on stderr. Only `run`, `skill`, `--help` and
`--version` print text. `database` is the name of the database the command is about, or null where it says so below. A command
that got nowhere prints `{error, refused}`: why, and whether it refused (exit 2) or failed (exit 1).

- `new` → `{database, url, envFile, created, changed, left, from, snapshot}`: `created` is false when the database was
  already there; `left` has the settings in files that could not be changed, and the file that overrides each.
- `reset` → `{database, url, envFile, changed, left, snapshot}`; `use-base` → `{database, changed, left}`.
- `status` → `{state, database, base, branch, worktree, from, clonedAt, migrations, uncheckedMigrations, checkpoints: [{name, savedAt}], settings, sharedIds, apps}`:
  `sharedIds` is false when the database gives out [ids](#ids-of-new-rows) by itself, and null without a database of its own or
  when that has no counters. `state` is `own`, `base` (the user chose the base), `undecided` (nobody chose yet; `database` is null) or `primary` (the primary
  checkout, on the base); `uncheckedMigrations` are migration folders that `migrations` says nothing about, and with one of those
  `promote` refuses; `settings` and `apps` are what `check` finds (`apps`: null when that can't be seen).
- `check` → `{state, database, wrong, clients, settings: [{key, file, database, branch}]}`: `database` is the one that this
  worktree should use; `settings` are those in env files that lead to another one, and `branch` whose that is.
- `env` → `{database, env}`: `database` is null in a primary checkout that works on the base.
- `diff` → `{database, base, branch, migrations, schema: {tables, enums}, data: {computedAt, tables, totals}}`: `added` is
  only in this branch, `removed` only in the base (`counts: null`: the table differs, but its rows can't be counted).
  `diff <table>` → `{database, base, branch, migrations, schema, data, rows: [{change, pk, columns}]}`, up to 1,000 of each kind.
  `diff <table> <id>` → `{database, base, branch, table, row: {pk, base, branch}}`, `null` for a side without the row.
- `merge` → `{merged, from, into, tables, conflicts, stayed, heldBack, warnings}`, also on the exit 2 of an open conflict:
  `from` and `into` are databases, `tables` counts what was `inserted`, `updated` and `deleted` in each. An open conflict has
  a `take` and `choices`, for `--take <take>=<side>`. With one side in `choices`, that side leaves the row out. `kind` and `because`
  say what clashes, and a `kind` with `replaced-` that the base was replaced since. `values` has the row as it was (`start`), and as
  it is in the `base` and in the `branch`. `stayed` has the rows that did not come over and the `reason`, with `isNew: false`
  for one that is in both databases and whose change stayed behind.
  `merge --undo` → `{undone, from, into, tables}`.
- `promote` → `{database, base, backup, diff}`: `diff.data.totals.baseRowsLost` counts the base rows that are now only in
  the backup; `diff` is null when the comparison failed.
- `checkpoint save`, `checkpoint restore` and `checkpoint rm` → `{database, checkpoint}`;
  `checkpoint ls` → `{database, checkpoints: [{name, savedAt}]}`: `database` is null when this checkout has none of its own.
- `rm` → `{database, dropped, checkpoints}`: `dropped` is false when there was none, and `database` then null.
- `prune` → `{orphans, dropped: [{name, checkpoints}], skipped: [{name, reason, message}], failed: [{name, error}]}`: `leftBehind` of
  an orphan counts its rows that the last merge into the base left behind, which are nowhere else. `skipped` has what was left alone, and with the `reason` `switched` only a `prune` with its name drops it.
- `ls` → `{databases: [{name, branch, from, checkpoints, current, pinned, clonedAt}], worktrees: [{path, branch, database, usesBase}]}`:
  every linked worktree; `database: null` with `usesBase: false` is one whose user has not chosen yet.
- `tree` → `{databases, startCopies, worktrees}`: `databases` is a flat list: `from` is the database each was copied from,
  `parent` the one it is drawn under (they differ once the source has been dropped). `orphan: true`: its worktree or branch is
  gone for certain. `doubt: {reason, message}`: no worktree here uses it, but another clone may, or with the `reason`
  `switched` the worktree that made it, which is on another branch now that its own was deleted.
- `update` → `{from, to, updated, changes: [{version, date, breaking, sections}], notes}`, also on the exit 2 of a version
  that breaks something: `updated` is false until it is installed, `sections` has lists of changes by their heading.
  `changelog` → `{from, to, changes: [{version, date, breaking, sections}]}`: `from` is the version you named, else the one
  before the last update, or null when that is not known: `changes` then has the installed version only.
- `config` → the setup in use, each value with its `source` (`saved`, `flag`, `env`, `dotenv`, `detected`, `found`,
  `own`, `default`), among them `sharedIds`, and `merge: {skip, refs}`, what `merge` remembers; it needs no server and never contains the connection string. `init` → `{base, envFile, envKey, file, snapshotBuilt}`.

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
command, and everything that drops or replaces data. It then offers a
short note for the project's `AGENTS.md` or `CLAUDE.md`, which agents read in every session,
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

Branch names are slugified and truncated to Postgres's 63-character limit; slug collisions are
detected, not silently overwritten.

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
automatically: `branchkit tree` then shows for each branch database whether its migrations are in
sync with your primary checkout, ahead of it, behind it, or not applied yet. Any other stack gets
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
- **Connection** — `--url` → the setup saved by `init` → `$DATABASE_URL` → `DATABASE_URL` in the primary checkout's `.env`, or else its
  `.env.local`, `.env.development.local`, `.env.development` or `.envrc`. A `$DATABASE_URL` that
  names a branch database is passed over.
  The database in that URL is the base.
- **Names** — `defaultNamingForBase` in core (`shop_dev` → `shop_snapshot`, `shop_dev_<branch>`).
- **pg_dump / pg_restore** — `$BRANCHKIT_PG_DIR`, else the folder saved by `init`, those inside the program, and every install it finds (`PATH`,
  Homebrew `postgresql@N` and `libpq`, Postgres.app, Debian/RHEL layouts), using the one
  of the server's major, or else the next newer one. Snapshot builds, refreshes, backups and promotes need them.

## Run it

```bash
pnpm --filter=@branchkit/cli exec tsx src/index.ts ls --worktree <path>
pnpm --filter=@branchkit/cli test        # real Postgres via testcontainers + real git worktrees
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
  reconnects mid-copy makes Postgres refuse; nothing changes, retry.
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
