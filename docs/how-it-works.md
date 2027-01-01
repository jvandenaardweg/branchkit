# How Branchkit works

Database branching means that every git branch can have its own copy of the database. When you give a branch one, Branchkit
has Postgres copy your dev database, the one your main branch uses. Then it points your env file to the copy. All databases
are on the one Postgres server that you already run. There is no other service, and nothing runs in the background.

## From your dev database to a branch

This is what happens when you run `branchkit new` on the branch `add-sale`:

1. Branchkit brings its idle copy of your dev database, the snapshot, up to date. Only the rows that changed are copied.
2. Postgres copies the snapshot to a new database, `shop_dev_add_sale`.
3. Branchkit writes the address of the new database to your env file.

From then on, the two databases are separate. Only with [shared ids](shared-ids.md), which are off by default, does the
branch still ask your dev database for each new id. What you change on the branch stays there, until you [merge it](merge.md)
or drop it.

![Your app is connected to the main database. Only the changed rows go from main to the snapshot, an idle copy. From the snapshot, each branch gets a full copy: a database for add-sale, one for new-cart and one for fix-tax.](images/snapshot.svg "Your app stays connected to your dev database, here called main. The snapshot gets only the rows that changed, and every branch gets a full copy of the snapshot.")

### Why there is a snapshot

Postgres can only copy a database in one go when nothing is connected to it, and your app is connected to your dev database
all day. So Branchkit keeps an idle copy, and makes the databases of branches from that one.

Because every `new` and `reset` first brings the snapshot up to date, a branch still starts with your data as it is at that
moment. Your app stays connected and can keep writing.

### What a branch gets

A branch gets all your tables and rows, and the settings of the database, such as a `search_path`. It doesn't get what
`GRANT` gave on the database itself.

It also gets the jobs that were waiting, when your app keeps its queue in Postgres. To prevent that an email is sent twice,
see [Keep jobs from running twice](merge.md#keep-jobs-from-running-twice).

## How long a copy takes

On a database of 5 GB:

| What happens | Time |
|---|---|
| `new`, when only rows changed | 3 to 8 seconds |
| `new`, after rows were deleted from the largest table | About 15 seconds |
| A full copy while nothing is connected to your dev database | Seconds |
| A full copy while your app is connected | 40 seconds to 2 minutes |

The last one is slower because Postgres can't copy a database that is in use. Branchkit then reads all data out with
`pg_dump` and writes it to a new database. Your app can go on in the meantime. This is only needed for the first copy, and
[in a few other cases](#when-the-snapshot-needs-a-full-copy).

While a step takes long, a line under it shows for how long it has been going, and how far a copy is. In a terminal that line
moves. In a script, in CI or for a coding agent, nothing can draw over a line, so Branchkit prints it every ten seconds:

```text
→ refresh shop_snapshot from shop_dev (full copy)
  988.0 MB / ~1.9 GB (53%)  ·  10s
```

Where Branchkit can't tell how far a step is, the line says `still going`.

How much room a copy takes depends on your disk. On Postgres 18 and later, with a disk that can share files between copies
(APFS, XFS or Btrfs), a copy takes no extra room at first, and grows with what you change. Elsewhere every branch has a full
copy, so the time and the room grow with your database.

## Which commands close connections

Some commands replace or copy a database that your app can be connected to. Postgres then closes those connections for a
moment, and an app that can't handle that has to start again:

| Command | Closes the connections to |
|---|---|
| `checkpoint save`, `checkpoint restore`, `reset` | The database of the branch. |
| `new --from <branch>` | The database that it copies. |
| `rm`, `uninstall` | The databases that they drop. |
| `promote`, `undo` of a promote, putting a backup back | Your dev database. |

`new`, `diff`, `merge`, `sync`, the `undo` of those two and `checkpoint rm` close none. `prune` leaves a database alone when something
is connected to it.

## The databases on your server

If you look at your server, you see a few more databases than branches. Their names come from your dev database, which
Branchkit calls the base:

| Name | What it is |
|---|---|
| `shop_dev` | Your dev database. A merge writes rows to it. Only a promote, or putting a backup back, replaces it. |
| `shop_snapshot` | The snapshot. It is only there to be copied. |
| `shop_dev_add_sale` | The database of the branch `add-sale`. |
| `ckpt_shop_dev_add_sale_before` | A [checkpoint](checkpoints.md) of that database, called `before`. |
| `shop_dev_bak_20261229081843` | A backup of your dev database, made before a promote. |
| `start_shop_dev_ffc9973dd9c7` | The data that a branch began with, which a [merge](merge.md) needs. It goes with the last database that began with it. |
| `shop_snapshot_next` | What [a command that was stopped](clean-up.md#when-a-command-was-stopped) had copied so far. |

`branchkit ls` lists them. The snapshot and the `start_` copies are together on one line below the list, with the room they
take.

## Migrations

Branchkit never changes your tables itself, and never runs your migrations. `branchkit diff` shows how the tables of two
databases differ. The migration that brings them together is yours, made with the tool that you use.

A database per branch helps here because each one has its own migration history. On a shared database, the migration of one
branch changes the tables and the history for every other branch. Prisma 7 then reports drift and wants a reset, which wipes
your local data. Prisma 8 has no reset, but won't migrate until the changes of the other branch are undone, with the data in
them.

Branchkit can tell you [which branch is missing a migration](find-branches.md#see-which-branch-is-missing-a-migration). It
knows Prisma 7 and 8, and Drizzle Kit 1.0 and the versions before it, also in a project that is moving from one to the other.
[Prisma and Drizzle](prisma-and-drizzle.md) has the commands for each.

## When not to use Branchkit

Something else fits better:

- For production. Branchkit is made for local development.
- To share a branch with your team. The databases are on your own computer.
- With a very large database on a disk that can't share files between copies, or on a Postgres before 18. Every branch is
  then a full copy, which takes [time and room](#how-long-a-copy-takes).
- When a small seed script is enough. If a branch doesn't need your own data, an empty database with a seed is simpler.

## Known limits

- It is for local development on macOS and Linux, not for production.
- Your Postgres has to be version 13 or newer, with a role that can create databases.
- [Some commands](#which-commands-close-connections), such as saving a checkpoint, close the connections to a database for a
  moment.
- Without worktrees, [your app has to start again](switch-branches.md#switch-to-another-branch) after you switch branches.
  `branchkit run` does that for you.
- `branchkit run` also overrides [the settings of your tests](env-files.md#tests-with-their-own-database), as real variables
  win over `.env.test`. It warns you when that file names another database.
- An encrypted connection, a Postgres after 19 and the version for Node need [`pg_dump` and
  `pg_restore`](install.md#pg_dump-and-pg_restore) on your computer.
- [Merging data](merge.md) is experimental.
- There is no command yet for a backup, for names of your own, for a shadow database, or for a database that drops itself on
  a date. The list that `branchkit` opens can make a backup.

## Compared with other ways

Many tools can give a branch its own database. Branchkit also shows whether the migrations of that branch match main, and
checks which database your running app really uses.

| Capability | A hosted database | Other local tools | Branchkit |
|---|---|---|---|
| Shows whether a branch's migrations match main | Often compares the tables instead | Rarely | Yes, for Prisma and Drizzle |
| Checks which database a running app uses | Rarely | Some check the env file, not the app | Yes, within [its limits](find-branches.md#what-status-cant-see) |
| A branch starts with your real data | Many copy it, others start empty or from a seed | Many copy it, others start from a seed | Yes, as it is now |
| A database per branch, all at once | Yes | Many do, others swap one in at a time | Yes, one per worktree |
| Your own migrations run unchanged | Yes | Yes, with most | Yes |
| Fast and small with a large database | Often | Depends on the tool and the disk | On Postgres 18 with APFS, XFS or Btrfs. Elsewhere a full copy per branch |
| Runs on the local Postgres you already have | No, it is a service with an account | Many do, others need a container, a proxy or a certain disk | Yes |
| Branches your team can reach | Yes | Usually not | No, only for local development |

Do you see a mistake? Please [open an issue](https://github.com/jvandenaardweg/branchkit/issues).

## Details

### When the snapshot needs a full copy

Copying only the changed rows is not always possible. Branchkit then makes a full copy and says why:

- after a migration on your dev database
- when more than a third of the data changed
- when your role is not a superuser, although the default role of a Homebrew or Docker Postgres is one

The new copy is made beside the snapshot and takes its place when it is done. If it fails, the branch gets the old snapshot,
with a warning.

### How a branch keeps its database

Branchkit doesn't keep a list of databases. What it knows about a database is in the comment of that database, and the rest
it reads from git. Only your [setup](settings.md#where-the-setup-is-saved) is in a file.

A branch has an id in the git config of your clone, once it has a database. Git moves that along when you rename the branch,
so the renamed branch keeps its database. A new branch with the old name then gets a database of its own.

A worktree has a random code in git's own folder for it, and its database has the same code. So the database also stays with
the worktree when you move that with `git worktree move`. When you remove the worktree the code goes too, and `prune` knows
that nothing uses the database any more.

### When you rename a branch

Rename it with `git branch -m`. A new branch and a delete of the old one look like a deleted branch.

A rename counts once you ran a command such as `run` or `env` on the renamed branch. If you delete the branch before that, a
new branch with the old name does get the database. When the git config can't be written, Branchkit goes by the code of the
worktree and the name only.

### After you delete a branch

`status`, `run` and `new` say where its database is. `branchkit new --from <database>` copies it for the branch you are on,
and `branchkit prune <database>` drops it. If you make a branch with the same name again, it gets that database back, with
the data that was in it. For a fresh copy, run `branchkit reset` on it.

### On a detached HEAD

A worktree on a detached HEAD gets a database that is named after its folder, such as `shop_dev_wt_shop_try`. During a rebase
it keeps the database of the branch. If you used several branches in that worktree, each with a database, Branchkit can't
tell which one you mean. It then refuses, and names them.

### How names are made

The name of a branch is written in lower case, with an underscore for everything that is not a letter or a digit. Postgres
allows 63 characters. A longer name is cut and ends in a short code, so two long names that start the same still get a
database each.

Two branches can also make the same name, such as `fix/tax` and `fix-tax`. Then the second one is refused, and the database
of the first stays as it is.

### Databases that aren't Branchkit's

Branchkit never takes a database that it has no record of. If `shop_dev_test` is your own test database, and you make a
branch called `test`, `new`, `diff` and the other commands that need a database for that branch refuse until you rename one
of the two. The branch can still work on your dev database, with `use-base`.

They also refuse a database that another clone or project still uses, until that clone or its worktree is gone. Only `rm` takes
it by the name of the database, and [asks about the other clone](clean-up.md#drop-the-database-of-one-branch). And they refuse
one that was made in another clone for a branch with another name, such as `fix/tax` for your `fix-tax`, also when that branch is
gone.

### Settings of the database

Postgres doesn't copy the settings of a database, so Branchkit sets them again. If your role may not set one, a warning names
it.
