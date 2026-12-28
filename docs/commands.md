# Everyday commands

The examples are from a shop. Its dev database is `shop_dev`, and the branch `add-sale` has a copy
of it called `shop_dev_add_sale`.

A command works on the branch you're on. To work on another one, name it, from any folder:
`branchkit status add-sale`. The [full reference](../apps/cli/README.md) has every command and option.

- [See all your databases](#see-all-your-databases)
- [Find a branch again](#find-a-branch-again)
- [Check which database your app uses](#check-which-database-your-app-uses)
- [Keep jobs from running twice](#keep-jobs-from-running-twice)
- [Try something risky](#try-something-risky)
- [Start from another branch](#start-from-another-branch)
- [See what a branch changed](#see-what-a-branch-changed)
- [Get what your dev database got since](#get-what-your-dev-database-got-since)
- [Bring the data back](#bring-the-data-back)
- [Clean up](#clean-up)
- [Switch branches in one folder](#switch-branches-in-one-folder)
- [Share settings with your team](#share-settings-with-your-team)

## See all your databases

```bash
branchkit
```

It lists every database under the one it was copied from:

```text
● shop_dev              7.8 MB  main · ~/code/shop
├─ ● shop_dev_add_sale  7.8 MB  add-sale · Add a sale price · ~/code/shop-add-sale        ✓ same migrations
└─ ● shop_dev_fix_tax   7.8 MB  fix-tax · Fix the tax on discounts · ~/code/shop-fix-tax  ▲ 1 not on main  ← here
   └─ ◆ before_rename   7.8 MB  checkpoint · just now

Not listed: shop_snapshot (7.8 MB), which Branchkit needs for new databases and merges
```

- The first one is your dev database.
- `shop_snapshot` is an idle copy of it. New branch databases are made from this one, so your app can
  stay connected to your dev database.
- With Prisma or Drizzle, the last column compares each database's migrations with your main branch.
  Here, `fix-tax` has one that isn't on main yet. Your dev database says `1 pending` there when a
  migration on main was not run on it yet.

In a terminal you can walk through the list with the arrow keys. Press `enter` to choose what to do
with the selected database. With a long list, press `/` and type a few letters of the name, or a word of what the branch is about.

`branchkit status` tells you about one database: the one you're using now.

## Find a branch again

A branch that an agent made can have a name like `x7c2e91`, which says nothing after a week. So the list also says
what each branch is about: the title of its pull request once that is merged, or else its newest migration or its first commit.

To say it yourself, run this on the branch:

```bash
branchkit describe "Add a sale price"
```

For another branch, name it first: `branchkit describe add-sale "Add a sale price"`. The description stays with the database,
also when the branch is gone.

If you only remember a word of the work, look for it:

```bash
branchkit ls discounts
```

That looks through the names, the descriptions, the titles of merged pull requests, the migrations and every commit of each
branch.

## Check which database your app uses

```bash
branchkit check
```

This asks Postgres which database your running app is connected to, so you don't have to trust the
env file.

## Keep jobs from running twice

Some apps keep a queue of jobs in Postgres, such as emails to send. A branch's database is a full copy,
so it has the jobs that were waiting too. If you start your worker on the branch, it can do them a second
time and send the same email twice.

The simplest is not to start the worker on a branch. If you need it there, first delete the waiting jobs
from the copy. `branchkit status` has to say that the branch has its own database. Then, for a table
called `jobs` with a `done_at` column:

```bash
branchkit run -- psql -c "DELETE FROM jobs WHERE done_at IS NULL"
```

After that, `merge` would also delete those jobs from your dev database, and `sync` would bring new ones
into the branch. To have both leave the table alone, put it in your project's `branchkit.json`:

```json
{
  "merge": { "skip": ["jobs"] }
}
```

`merge` reads that file on your main branch, so commit it there. Until then, add `--skip jobs` to each
`branchkit merge`.

## Try something risky

Save a checkpoint before a migration, a seed or a big update:

```bash
branchkit checkpoint save before-rename
```

If it goes wrong, go back:

```bash
branchkit checkpoint restore before-rename
```

To throw away everything and start over with a fresh copy of your dev database, use
`branchkit reset`.

## Start from another branch

```bash
branchkit new --from add-sale
```

You get a copy of the database of `add-sale` instead of a copy of your dev database.

## See what a branch changed

```bash
branchkit diff
```

It compares the branch's database with your dev database. Start with the tables, then look at one
table, then at one row:

```bash
branchkit diff products
branchkit diff products 2
```

From another folder, or on your main branch, name the branch first: `branchkit diff add-sale products`.

## Get what your dev database got since

Your dev database goes on while you work on a branch. To bring what changed there into the branch, and
keep what you did on it:

```bash
branchkit sync
```

It shows what will change and asks first. `branchkit sync --undo` takes it back. It is as experimental
as `merge`, which goes the other way.

## Bring the data back

Merge the code first, and run its migrations on your main branch.

When this is the only branch with data to keep, run this on the branch:

```bash
branchkit promote
```

A copy of the branch's database becomes your new dev database. What only the old
one had is not in it, so Branchkit first shows what you would lose. It keeps the old database as a
backup, and `branchkit promote --undo` puts that back.

With several branches, a second `promote` would replace what the first one brought in. Use `merge`
then, also on the branch:

```bash
branchkit merge
```

It adds only what the branch changed, and leaves the rest of your dev database alone. It shows what
it will do and asks first, and `branchkit merge --undo` takes it back.

Merging is experimental. Read [Merge the data of a branch](merge.md) before you use it. It says what
happens when both sides changed a row, and why a new row can stay behind.

## Clean up

```bash
branchkit rm
```

This drops the database of the branch you're on, with its checkpoints. The branch itself stays. For
another branch, name it: `branchkit rm add-sale`.

```bash
branchkit prune
```

This finds the databases of worktrees and branches that no longer exist, shows them, and drops them
once you say yes.

`branchkit new` can also do this for you. It then drops a database once its worktree or branch has
been gone for 7 days. That is off until you turn it on:

```bash
branchkit config set auto-prune on
```

To keep a database whatever happens, protect it. Nothing drops or replaces it until you run
`branchkit unprotect`:

```bash
branchkit protect
```

`branchkit ls` shows a 🔒 after its name.

## Switch branches in one folder

Without worktrees, your env file still points to the old database after you switch branches.
`branchkit run` starts your app on the right one anyway. To have the env file follow by itself, say
yes to the git hook that `branchkit new` offers, or add it later:

```bash
branchkit hook install
```

[Branches without worktrees](../apps/cli/README.md#branches-without-worktrees) has the details.

## Share settings with your team

Most projects need no settings: Branchkit finds `DATABASE_URL` in your env file. If your app reads
another variable, put its name in a file called `branchkit.json` and commit it. Then Branchkit works
for everyone who clones the project:

```json
{
  "envKey": "POSTGRES_URL"
}
```

If you already set Branchkit up for yourself, it can write the file for you:

```bash
branchkit config share
```

The [reference](../apps/cli/README.md#settings-for-your-team) lists what else can be in the file.
Your connection string never goes in there.
