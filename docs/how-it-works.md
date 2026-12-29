# How Branchkit works

All databases are on the one Postgres server that you already run. When you give a branch its own database, Branchkit has Postgres copy a database, and points your env file to the copy. There is no other service, and nothing
runs in the background.

## The databases on your server

Their names come from your dev database, which Branchkit calls the base:

| Name | What it is |
|---|---|
| `shop_dev` | Your dev database, which your main branch uses. A merge writes rows to it. Only a promote, or putting a backup back, replaces it. |
| `shop_snapshot` | An idle copy of your dev database. It is only there to be copied. |
| `shop_dev_add_sale` | The database of the branch `add-sale`. |
| `ckpt_shop_dev_add_sale_before` | A [checkpoint](checkpoints.md) of that database, called `before`. |
| `shop_dev_bak_20261229081843` | A backup of your dev database, made before a promote. |
| `start_shop_dev_ffc9973dd9c7` | The data that a branch began with, which a [merge](merge.md) needs. It goes with the last database that began with it, and `ls` says how much room these copies take. |

The name of a branch is written in lower case, with an underscore for everything that is not a letter or a digit. Postgres allows 63 characters. A longer name is cut and ends in a short code, so two long names that start the
same still get a database each. Two branches can also make the same name, such as `fix/tax` and `fix-tax`. Then the second one is refused, and the database of the first stays as it is.

## Why there is a snapshot

Postgres can only copy a database when nothing is connected to it. Your app is connected to your dev database all day. So Branchkit keeps an idle copy, the snapshot, and makes the databases of branches from that one.

Every `new` and `reset` first brings the snapshot up to date, so a branch starts with your data as it is at that moment. Only the rows that changed are copied. Your app stays connected and can keep writing.

When that can't be done, Branchkit makes a full copy and says why. That happens after a migration on your dev database, or when more than a third of the data changed. The new copy is made beside the snapshot and takes its place
when it is done. When it fails, the branch gets the old snapshot, with a warning.

Copying only the changed rows needs a superuser, which the default role of a Homebrew or Docker Postgres is. With another role, every `new` and `reset` makes a full copy.

## How long a copy takes

On a database of 5 GB:

| What happens | Time |
|---|---|
| `new`, when only rows changed | 3 to 8 seconds |
| `new`, after rows were deleted from the largest table | About 15 seconds |
| A full copy while nothing is connected to your dev database | Seconds |
| A full copy while your app is connected | 40 seconds to 2 minutes |

On Postgres 18 and later, on a disk that can share files between copies (APFS, XFS or Btrfs), a copy takes no extra room at first. It grows with what you change. Elsewhere every branch has a full copy, so the time and the room on
your disk grow with your database.

## What a branch gets

A branch gets all your tables and rows, and the settings of the database, such as a `search_path`. It doesn't get what `GRANT` gave on the database itself. Postgres copies neither, so Branchkit sets the settings again, and
names one that your role may not set in a warning.

It also gets the jobs that were waiting, when your app keeps its queue in Postgres. [Keep jobs from running twice](merge.md#keep-jobs-from-running-twice) says what to do about that.

## How a branch finds its database again

Branchkit doesn't keep a list of databases. What it knows about a database is in the comment of that database, and the rest it reads from git. Only your [setup](env-files.md#change-the-setup) is in a file.

- **A worktree** has a random code in git's own folder for it, and its database has the same code. So the database stays with the worktree when you rename the branch or move the folder with `git worktree move`. When you remove the
  worktree the code goes too, and `prune` knows that nothing uses the database any more.
- **A branch** has an id in the git config of your clone, once it has a database. Git moves it along when you rename the branch, and removes it when you delete the branch. So after a rename, a new
  branch with the old name doesn't get its database.
- **A worktree on a detached HEAD** gets a database that is named after its folder, such as `shop_dev_wt_shop_try`. During a rebase it keeps the database of the branch. If it already has databases of several branches, Branchkit refuses there.

Branchkit never takes a database that it has no record of. If `shop_dev_test` is your own test database, and you make a branch called `test`, the commands on that branch refuse until you rename one of the two. `use-base` does work. They also refuse a
database that another clone or project still uses, until that clone or its worktree is gone.

After you delete a branch, `status`, `run` and `new` say where its database is. `branchkit new --from <database>` copies it for the branch you are on, and `branchkit prune <database>` drops it. If you make the same branch again, it goes on with
that database.

Rename a branch with `git branch -m`. A new branch and a delete of the old one look like a deleted branch. A rename counts once you ran a command such as `run` or `env` on the renamed branch. If you delete it before that, a new branch
with the old name does get the database. When the git config can't be written, Branchkit goes by the code of the worktree and the name only.

## Migrations

Branchkit never changes your tables itself, and never runs your migrations. `branchkit diff` shows how the tables of two databases differ. The migration that brings them together is yours, made with the tool that you use.

On a shared database, the migration of one branch changes the tables and the migration history for every other branch. Prisma 7 then reports drift and wants a reset, which wipes your local data. Prisma 8 has no reset, but won't migrate until the
changes of the other branch are undone, with the data in them. With a database per branch, each one has its own history.

[Which branch is missing a migration](find-branches.md#see-which-branch-is-missing-a-migration) shows how Branchkit compares them. It knows Prisma 7 and 8, also a project that is moving between them, and Drizzle.

## Compared with other ways

Many tools can give a branch its own database. Branchkit also shows whether the migrations of that branch match main, and checks which database your running app really uses.

| Capability | A hosted database | Other local tools | Branchkit |
|---|---|---|---|
| Shows whether a branch's migrations match main | Often compares the tables instead | Rarely | Yes, for Prisma and Drizzle |
| Checks which database a running app uses | Rarely | Some check the env file, not the app | Yes, within [its limits](find-branches.md#check-which-database-your-app-really-uses) |
| A branch starts with your real data | Many copy it, others start empty or from a seed | Many copy it, others start from a seed | Yes, as it is now |
| A database per branch, all at once | Yes | Many do, others swap one in at a time | Yes, one per worktree |
| Your own migrations run unchanged | Yes | Yes, with most | Yes |
| Fast and small with a large database | Often | Depends on the tool and the disk | On Postgres 18 with APFS, XFS or Btrfs. Elsewhere a full copy per branch |
| Runs on the local Postgres you already have | No, it is a service with an account | Many do, others need a container, a proxy or a certain disk | Yes |
| Branches your team can reach | Yes | Usually not | No, only for local development |

Do you see a mistake? Please [open an issue](https://github.com/jvandenaardweg/branchkit/issues).

## Known limits

- It is for local development on macOS and Linux, not for production. Your Postgres has to be version 13 or newer, with a role that can create databases.
- [Saving a checkpoint or copying another branch](checkpoints.md#good-to-know) closes the connections to that database for a moment.
- Without worktrees, [your app has to start again](switch-branches.md#switch-to-another-branch) after you switch branches. `branchkit run` does that for you.
- `branchkit run` also overrides the settings of your tests, as real variables win over `.env.test`. It warns you when that file names another database. In a package whose own env file sets the variable to another
  database, `run` leaves it alone and says so.
- An encrypted connection, a Postgres after 19 and the version for Node need [`pg_dump` and `pg_restore`](install.md#pg_dump-and-pg_restore) on your computer. The list that `branchkit` opens warns you, and installs them with Homebrew when you press `i`.
- [Merging data](merge.md) is experimental.
- There is no command yet for a backup, for names of your own, for a shadow database, or for a database that drops itself on a date. The list that `branchkit` opens can make a backup.
