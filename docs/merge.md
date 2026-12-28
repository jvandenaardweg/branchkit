# Merge the data of a branch

`branchkit merge` brings the rows that a branch changed into your dev database, the one your main
branch uses. Everything else in there stays as it is. `branchkit sync` goes the other way: it brings
what changed in your dev database [into a branch](#bring-your-dev-databases-changes-into-a-branch).

**This is experimental.** It shows what it will do before it writes anything, and you can take a
merge back. Still, read what it shows before you say yes.

The examples are from a shop. Its dev database is `shop_dev`, and the branch `add-sale` has a copy
of it.

- [Do you need a merge?](#do-you-need-a-merge)
- [Merge a branch](#merge-a-branch)
- [When both sides changed a row](#when-both-sides-changed-a-row)
- [When new rows have the same id](#when-new-rows-have-the-same-id)
- [Share ids between branches](#share-ids-between-branches)
- [Take a merge back](#take-a-merge-back)
- [Bring your dev database's changes into a branch](#bring-your-dev-databases-changes-into-a-branch)
- [Leave tables out](#leave-tables-out)
- [Ids without a foreign key](#ids-without-a-foreign-key)
- [Good to know](#good-to-know)

## Do you need a merge?

Often you don't. Migrations are part of your code, so they come along when you merge that. If the
branch only has test data, drop its database with `branchkit rm`.

If you do want to keep data, there are two ways:

- **Only one branch has data to keep:** run `branchkit promote` on it. A copy of its database
  replaces your dev database. This is the simple way, but what only your dev database had is gone
  from it. Branchkit first shows what you would lose, and keeps the old database as a backup, which
  `branchkit promote --undo` puts back.
- **Several branches have data to keep, or your dev database has new data too:** use
  `branchkit merge`. A second `promote` would replace what the first one brought in. A merge keeps
  that.

## Merge a branch

Merge the code first, and run its migrations on your main branch. Both databases need the same
migrations. If one lacks any, `merge` stops and gives you the command to run.

Then run this on the branch:

```bash
branchkit merge
```

From another folder, or on your main branch, name the branch: `branchkit merge add-sale`.

It shows what will change, and asks:

```text
shop_dev_add_sale into shop_dev

  TABLE     ROWS
  products  1 new · 2 changed

This writes these changes to shop_dev. `branchkit merge --undo` takes them back.
… Continue? [y/N]
```

After your yes, and when everything came over, it also gives you the command that drops the branch's
database, for when you are done with it.

With `--dry-run` it only shows this, and gives you a code for it:

```text
With --plan 1a5522cc, a merge does only this: it stops when something in it changed since
```

Use that code to look first and merge later, or to let an agent merge what it showed you:

```bash
branchkit merge --yes --plan 1a5522cc
```

Suppose somebody deletes a product on the branch in the meantime. Then this writes nothing. It shows
what the merge would do now, with a new code. The code stays the same when your dev database changes
something else. With `--yes` alone, you get whatever there is to merge at that moment.

When there is a [conflict](#when-both-sides-changed-a-row), add your choice to the same command:
`--yes --plan 1a5522cc --take branch`. Your choice can bring up something new. With the branch's price
comes its SKU, for example, and another product has that one already. Then the merge stops too, and shows you that first.

Branchkit kept the data that the branch began with. It compares both databases with that, so it
knows which side changed what. Suppose `add-sale` lowered two prices, and you gave a lamp another
name in your dev database. After the merge you have the new prices and the new name.

You can merge the same branch as often as you like. Each merge starts where the last one ended.

## When both sides changed a row

If they changed different columns, both changes are kept. If they changed the same column, that is a
conflict, and you choose:

```text
shop_dev_add_sale into shop_dev: nothing is merged yet

1 conflict. Merge again and say which side wins:

  products 1: both changed it
    COLUMN  BEFORE  BASE   BRANCH
    price   12.00   13.00  11.00
    --take products:1=base  or  --take products:1=branch
```

`base` is your dev database. Run the merge again with your choice:

```bash
branchkit merge --take products:1=branch
```

- `--take products=base` settles a whole table, and `--take branch` settles everything. You can
  combine them: `--take products=base,orders=branch`.
- Nothing is written while a conflict is open.
- It is also a conflict when one side deleted a row that the other changed, or when both have a row
  with the same email and only one may have that.
- In a date column like `updated_at`, the later time wins without a question.
- If you leave out a new row this way, it stays in the branch. A later merge brings it over by
  itself, once nothing is in its way.

## When new rows have the same id

Many tables count their ids: 1, 2, 3. A branch is a copy, so it goes on counting from the same
number as your dev database. Add a row to both, and both get id 6:

```text
nothing merged from shop_dev_add_sale into shop_dev: 0 of 1 new row came over

1 new row stays in shop_dev_add_sale: an id never changes, and shop_dev gave out the number already
  products 6  its number is taken
```

Branchkit never changes an id, because it can be in places that it can't see, like a link or a file
name. So the row stays in the branch, together with new rows that belong to it. The rest of the
merge goes on. `rm`, `prune` and `reset` warn you before they drop such rows.

What you can do:

- **Now:** add the row to your dev database again, by hand or with your app. It gets another id
  there.
- **Next time:** run `branchkit sync` on the branch before you add rows. New rows then get ids that
  your dev database has not used yet. This helps as long as your dev database gets no new rows
  in the same tables before you merge.
- **With several branches side by side:** let them share ids, as the next part explains.

Tables with UUIDs don't have this problem. Two new rows with the same id and the same values count
as one row, unless other new rows point at them.

## Share ids between branches

With this setting, a branch takes every new id from the counter of your dev database. No two
databases give out the same one, so all new rows can be merged:

```text
branch add-sale   adds a product   gets id 8
branch new-cart   adds a product   gets id 9
your dev database adds a product   gets id 10
```

It is experimental too, and off until you turn it on:

```bash
branchkit config set shared-ids on
```

It works for the branch databases that you make from then on. For one that you have already, `branchkit reset`
makes a new copy, without the changes of the branch.

You don't have to change your code. It works for every `serial` and identity column that your dev
database has too.

**What it adds to your server:**

- a role called `branchkit_counter`, which can only move the counters of your dev database forward.
  Its password is random, but every role on your server can read it. Somebody who uses it can use up
  numbers, even all of them, but can't see or change data.
- one function in your dev database
- two triggers in each branch database for every column that counts, and the functions they use.
  Every role can call those too. Somebody who does can use up ids, make the branch count for itself,
  or make an insert there fail, but can't see or change data.

None of it shows up in a schema dump, or in a migration that Prisma or Drizzle makes.

**What to expect:**

- Ids can skip numbers. If you drop a branch, the ids it used are not used again.
- An insert takes a fraction of a millisecond longer.
- An insert never fails because the branch can't reach your dev database. The branch then counts for
  itself, and your dev database can give out the same id.
- A table that only the branch has counts for itself. So does every table after
  `prisma migrate reset`, and a column that gets another name or another counter in the branch.
- A counter is only shared if every column that it fills is a whole number, not two of them are in
  the same table, and none is what a table is partitioned by.
- Rows that a migration adds keep the ids that the branch counts itself, so that the same migration
  gives the same ids everywhere. That works with Prisma and Drizzle, and with any tool that changes
  tables in the same transaction. It does not see that rows come from another tool's migration if
  that only adds rows.
- Your Postgres role has to be a superuser, and the server needs `dblink`, one of the extensions
  that come with Postgres. If either is missing, `branchkit new` says so and the branch counts for
  itself.
- `branchkit status` warns you when a branch counts for itself while the setting is on.

`branchkit config set shared-ids off` turns it off for the branch databases that you make after that.
The function and the role stay until you [remove them](../apps/cli/README.md#uninstall).

## Take a merge back

```bash
branchkit merge --undo
```

On a branch, it takes back what you did last with that branch: a merge, or a `sync`. On your main
branch, it is the last merge into your dev database. It says which one it is before it does anything.

It puts back every value that the merge wrote, takes out the rows it added and brings back the
rows it deleted. What was written since stays, also in another column of the same row: when the merge
changed a price and you changed the name after that, the price goes back and the name stays.

When a value that the merge wrote changed again, it changes nothing and says which one:

```text
error: what the merge wrote changed again after it, so undoing it would lose that: products 1 (price)
```

In a table without a primary key, Branchkit can't tell which row became which. There it stops as soon
as there are more or fewer of a row than the merge left, also when you put one back yourself.

It also stops when something new needs a row that would go, such as an order of a customer that the
merge added.

### Take back an older one

You can also name a branch, to take back its merge when other branches were merged after it. `--list`
shows what you can undo:

```bash
branchkit merge --list
```

```text
  WHEN      FROM               INTO      ROWS
  just now  shop_dev_fix_tax   shop_dev  2 changed
  just now  shop_dev_add_sale  shop_dev  1 new · 1 changed
```

```bash
branchkit merge --undo add-sale
```

The other merges stay. When a later one changed a value that this one wrote, it changes nothing and
says which one. That is also so when both branches made the same change: undo the later merge first.

### What can't be undone

- **An earlier merge of the same branch.** Only its last one can be undone, and a `sync` of the branch
  counts too.
- **A merge of a branch whose database is gone**, after `rm` or `prune`. What an undo puts back is kept
  with that database.
- **A merge from before a migration** that added or changed a table or column, in either database. What
  an undo puts back no longer fits the tables then. In a project with many migrations, this means that
  you can undo a merge until the next one.
- **A merge from before a `reset` or `promote` of the branch**, or from after the checkpoint that you put
  the branch back to.
- **A merge into a database that was replaced since**, such as by a `promote` of another branch.
- **A merge from before another one that can't be undone.** Branchkit has to know what every later merge
  brought, to leave that alone. Say you merged `fix-tax`, and `add-sale` twice after that. The first
  merge of `add-sale` can't be undone any more, so the one of `fix-tax` can't either.

## Bring your dev database's changes into a branch

Run this on the branch:

```bash
branchkit sync
```

The branch gets what your dev database got since, and keeps its own changes. It is a merge in the other
direction, so everything on this page goes for it too: it shows what it will do and asks first, it has
the same options, and `branchkit sync --undo` takes it back.

From another folder, name the branch: `branchkit sync add-sale`. `branchkit merge main`, which did this
before there was a `sync`, still works.

## Leave tables out

```bash
branchkit merge --skip sessions,audit
```

New rows that point at a new row in one of those tables stay behind too. This is for one merge. To
leave the tables out of every merge, name them in the [settings of your project](commands.md#share-settings-with-your-team):

```json
{
  "merge": { "skip": ["sessions", "audit"] }
}
```

## Ids without a foreign key

Some columns hold the id of another row, but Postgres doesn't know that, as there is no foreign key.
If that other row stays behind, the id would point at the wrong one. Branchkit goes by the names of
columns, like `product_id` or `created_by`, and warns you before it writes.

If the warning is right, you can leave the table out with `--skip activity`. Or give the column a real
foreign key, in a migration. Then a new row stays behind only when the row it points at does.

## Good to know

**Your Postgres role**

- It has to be a superuser, which the default one of a Homebrew or Docker Postgres is.
- From Postgres 15 on, a superuser can also allow another role to merge:

```sql
GRANT SET ON PARAMETER session_replication_role, deadlock_timeout TO <role>;
```

**While it writes**

- It writes everything in one transaction, so you get all of it or nothing.
- Your app can stay connected. Its own writes to those tables wait until the merge is done.
- Triggers don't run for merged rows. They ran in the branch when you made the change, and what they
  wrote there is merged too.
- Postgres can check a few rules only once the rows are there, such as a unique index on an
  expression. If the merged rows break one, nothing is changed, and it says which.

**Migrations**

- Rows that a migration added to both databases count as the same row if they got the same id. If
  not, a warning says that one of the databases can have them twice.
- `drizzle-kit migrate` skips a migration that is older than the newest one a database has, without
  saying so. That happens when you merge the code of two branches in another order than you made
  them. `merge` does tell you, and gives you a command that runs it. You need `psql` for that.
- If you changed tables by hand, without a migration, `merge` can't compare the data and stops. It
  says which tables.

**Copies of copies**

- If you made a branch from another branch, and merged that one first, the new one doesn't know
  that. Rows that both have are one row if they are still the same. If one side changed them since,
  they stay behind.
- The same goes for a checkpoint from before a merge, once you restore it.
- If you replaced your dev database after a merge, with a promote of another branch or with a
  backup, it can lack rows that this branch brought in. `branchkit sync` then asks about each of those
  rows, so you don't lose them.

**What it can't merge**

- Large objects.
- A few kinds of tables, such as one with a trigger that is set to always run. It names the table,
  and `--skip` leaves it out.
- A branch database that an older Branchkit made, as it has no record of the data it began with.
  `branchkit reset` gives it one, and drops its changes.

Scripts and agents can use `--json`. The [reference](../apps/cli/README.md#json-output) has the
keys.
