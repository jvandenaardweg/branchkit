# Merge the data of a branch

`branchkit merge` brings the rows that a branch changed into your dev database, the one your main branch uses. Everything
else in there stays as it is. `branchkit sync` goes the other way, and [brings what changed in your dev database into a
branch](#bring-your-dev-databases-changes-into-a-branch).

**This is experimental.** It shows what it will do before it writes anything, and you can take a merge back. Still, read what
it shows before you say yes.

## Do you need a merge?

Often you don't. Migrations are part of your code, so they come along when you merge that. If the branch only has test data,
drop its database with `branchkit rm`.

If you do want to keep data, it depends on where that data is:

- When several branches have some, or your dev database has new data too, use `merge`. It adds only what the branch changed.
- When only one branch has data to keep, [`branchkit promote`](promote.md) is simpler. It replaces your whole dev database
  with a copy of the branch's database, so you lose the rows that only your dev database has.

![The same products table in two databases, main and add-sale. Before: add-sale changed the price of the notebook to 12.00, and main changed the price of the tape to 2.50. Merge copies the row of the notebook to main, and main keeps its own price of the tape. Sync copies the row of the tape to add-sale, and add-sale keeps its own price of the notebook. Promote replaces everything in main with a copy of add-sale. The backup has main as it was before that, with the tape at 2.50.](images/merge.svg "Merge and sync only bring over the rows that changed. Promote replaces your whole dev database, here called main, and keeps the old one as a backup.")

## Merge a branch

In this example, the branch `add-sale` lowered two prices and added a product. You want those in your dev database,
`shop_dev`.

1. Merge the code of `add-sale` into your main branch, and [run its
   migrations](prisma-and-drizzle.md#bring-the-migration-to-your-main-branch) there. Both databases need the same migrations.
   If one lacks any, `merge` stops and gives you the command to run.

2. Stay on your main branch, and name the branch whose data you want. It shows what will change:

   ```bash
   branchkit merge add-sale
   ```

   ```text
   shop_dev_add_sale into shop_dev

     TABLE     ROWS
     products  1 new · 2 changed

   ? This writes these changes to shop_dev. `branchkit undo add-sale` takes them back.
     Merge is experimental. Continue? [y/N]
   ```

   On the branch itself, `branchkit merge` does the same. The other examples on this page are also for when you are on your
   main branch.

3. Say yes if that is right. It says what came over:

   ```text
   merged shop_dev_add_sale into shop_dev

     TABLE     ROWS
     products  1 new · 2 changed
   Done with this branch? `branchkit rm add-sale` drops its database.
   ```

4. Look at the result in your app before you drop the branch's database. Once that is gone, you can't [take the merge
   back](#take-a-merge-back).

You can also keep the database and merge the same branch again later. Each merge starts where the last one ended.

A coding agent only merges when you ask for it. It first shows you what would change and waits for your yes. When both sides
changed a row, it shows both values and you choose.

### How it knows what the branch changed

Branchkit kept the data that the branch began with. It compares both databases with that, so it knows which side changed
what.

Suppose `add-sale` lowered the price of the notebook, and you gave the notebook another name in your dev database. After the
merge you have the new price and the new name.

## When both sides changed a row

If they changed different columns, both changes are kept. If they changed the same column, only you can say which value is
right. That is a conflict, and nothing is written until you choose:

```text
shop_dev_add_sale into shop_dev: nothing is merged yet

1 conflict. Merge again and say which side wins:

  products 2: both changed it
    COLUMN  BEFORE  BASE   BRANCH
    price   15.00   14.00  12.00
    --take products:2=base  or  --take products:2=branch

  For a whole table: --take products=base. For everything: --take base, or --take branch
```

`BASE` is your dev database. Run the merge again with your choice, here the price of the branch:

```bash
branchkit merge add-sale --take products:2=branch
```

With more conflicts, you can settle a whole table or combine choices:

| Option | Who wins |
|---|---|
| `--take branch` | The branch, in every conflict. |
| `--take products=base` | Your dev database, in the table `products`. |
| `--take products=base,products:2=branch` | Your dev database in `products`, but the branch for row 2. |

It is also a conflict when one side deleted a row that the other changed. The same goes for two rows with the same SKU, when
only one may have that. In a date column like `updated_at`, the later time wins without a question.

A new row that you leave out this way stays in the branch. A later merge brings it over by itself, once nothing is in its
way.

## When new rows have the same id

Many tables count their ids: 1, 2, 3. A branch is a copy, so it goes on counting from the same number as your dev database.
If you add a product to both, both get id 5:

```text
nothing merged from shop_dev_fix_tax into shop_dev: 0 of 1 new row came over

1 new row stays in shop_dev_fix_tax: an id never changes, and shop_dev gave out the number already
  products 5  its number is taken
```

The same happens when two branches both added a product. The first merge brings its product over, and the product of the
second branch stays behind.

Branchkit never changes an id, because it can be in places that it can't see, like a link or a file name. So the row stays in
the branch, together with new rows that belong to it, and the rest of the merge goes on. `rm`, `prune` and `reset` warn you
before they drop such rows.

To get the row over now, add it to your dev database again, by hand or with your app. It gets another id there.

To prevent it next time, you have two options:

- Run `branchkit sync` on the branch before you add rows, so that they get ids that your dev database hasn't used. This works
  until your dev database gets new rows in the same tables.
- With several branches side by side, let them [share ids](shared-ids.md). No two databases then give out the same one.

Tables with UUIDs don't have this problem.

## Take a merge back

```bash
branchkit undo
```

On your main branch, this takes back the last merge into your dev database, or the last [promote](promote.md#take-a-promote-back) when that came
later. On another branch, it takes back what you did last with that branch: a merge, a `sync` or a promote. It says which one it
is, and asks before it does anything.

It puts back every value that the merge wrote, takes out the rows it added and brings back the rows it deleted. What was
written since stays, also in another column of the same row. So if the merge changed a price and you changed the name after
that, the price goes back and the name stays.

If a value that the merge wrote changed again, an undo would lose that. Then it changes nothing and says which one:

```text
error: what the merge wrote changed again after it, so undoing it would lose that: products 2 (price)
```

### Take back an older one

To take back the merge of a branch when other branches were merged after it, first see what you can undo:

```bash
branchkit undo --list
```

```text
  WHEN      FROM               INTO      ROWS
  just now  shop_dev_fix_tax   shop_dev  1 changed
  just now  shop_dev_add_sale  shop_dev  1 new · 2 changed
```

Then name the branch:

```bash
branchkit undo add-sale
```

The other merges stay. If a later one changed a value that this one wrote, or both made the same change, it stops and says
which one. Undo the later merge first. Some merges [can't be undone](#what-cant-be-undone) any more.

## Bring your dev database's changes into a branch

While you work on a branch, your dev database can get new data. To have that on the branch too, run this on it:

```bash
branchkit sync
```

The branch gets what your dev database got since, and keeps its own changes. It is a merge in the other direction, so
everything on this page goes for it too. Both databases need the same migrations. It shows what it will do and asks first, it
has the same options, and `branchkit undo` takes it back.

From another folder, name the branch: `branchkit sync add-sale`.

## Leave tables out

Some tables have nothing that you want to merge, such as sessions or a log. Name them with `--skip`:

```bash
branchkit merge add-sale --skip sessions,audit
```

New rows in other tables that point at a new row in one of those stay behind too.

This is for one merge. To leave the tables out of every merge, name them in the [settings of your
project](settings.md#share-the-settings-with-your-team):

```json
{
  "merge": {
    "skip": [
      "sessions",
      "audit"
    ]
  }
}
```

`merge` reads that file on your main branch, so commit it there.

## Keep jobs from running twice

Some apps keep a queue of jobs in Postgres, such as emails to send. A branch's database is a full copy, so it has the jobs
that were waiting too. If you start your worker on the branch, it can send the same email a second time.

The simplest is not to start the worker on a branch. If you need it there, delete the waiting jobs from the copy first:

1. Run `branchkit status`. It has to say that the branch has its own database.
2. Delete the jobs. This is for a table called `jobs` with a `done_at` column:

   ```bash
   branchkit run -- psql -c "DELETE FROM jobs WHERE done_at IS NULL"
   ```

3. Leave the table out of every merge, [as above](#leave-tables-out): `"skip": ["jobs"]`. Otherwise `merge` also deletes
   those jobs from your dev database, and `sync` brings new ones into the branch.

Until that setting is on your main branch, add `--skip jobs` to each merge.

## Look first and merge later

To see what a merge would do without the question, use `--dry-run`. It also gives you a code for exactly that merge:

```text
With --plan 4254fcc3, a merge does only this: it stops when something in it changed since
```

This is useful when an agent does the merge for you. It shows you the plan, and after your yes it merges only that:

```bash
branchkit merge add-sale --yes --plan 4254fcc3
```

If the branch changed in the meantime, this writes nothing. It shows what the merge would do now, with a new code, and exits
with 2. With `--yes` alone, you get whatever there is to merge at that moment.

## Details

### Where you can run it

`merge` goes into your dev database, so run it on the branch itself or on your main branch. From the folder of another
branch, add `--worktree main`: `branchkit merge add-sale --worktree main`.

`branchkit merge main` and `branchkit sync main` on a branch do the same as `branchkit sync`. If you are on `fix-tax` and
want the data of `add-sale`, that takes two steps, because a merge never goes from one branch into another. First run
`branchkit merge add-sale --worktree main`, and then `branchkit sync` on `fix-tax`.

### What your Postgres role needs

It has to be a superuser, which the default one of a Homebrew or Docker Postgres is. From Postgres 15 on, a superuser can
also allow another role to merge:

```sql
GRANT SET ON PARAMETER session_replication_role, deadlock_timeout TO <role>;
```

### While it writes

It writes everything in one transaction, so you get all of it or nothing. Your app can stay connected, but its own writes to
those tables wait until the merge is done.

Triggers don't run for merged rows. They ran in the branch when you made the change, and what they wrote there is merged too.

Postgres can check a few rules only once the rows are there, such as a unique index on an expression. If the merged rows
break one, nothing is changed, and it says which.

### What the code of a plan covers

The code stays the same when your dev database changes something else. A yes on a terminal is also only for what was on the
screen.

A merge that waits for your choice in a conflict gives you a code too, and so does one without `--yes` where nobody can
answer. Add your choice to the same command: `--yes --plan 7b060e73 --take branch`. If you used `--skip`, pass that again.

Your choice can bring up something new. The branch's price can come with its SKU, for example, while another product has that
one already. Then the merge stops too, and shows you that first.

### What can't be undone

- An earlier merge of the same branch. Only its last one can be undone, and a `sync` of the branch counts too.
- A merge of a branch whose database is gone, after `rm` or `prune`. What an undo puts back is kept with that database.
- A merge from before a migration that added or changed a table or column, in either database.
- A merge from before a `reset` or `promote` of the branch, or from after the checkpoint that you put the branch back to.
- A merge into a database that was replaced since, such as by a `promote` of another branch.
- A merge from before another one that can't be undone.

So after the next migration you can't undo any of the merges before it, because the values that an undo puts back no longer
fit the tables.

An undo leaves alone what later merges brought, so Branchkit has to know what that was. When it doesn't know that for a later
merge, it can't undo the earlier one either. Say you merged `fix-tax`, and `add-sale` twice after that. Only the last merge
of `add-sale` can still be undone. The first one can't, and so the one of `fix-tax` before it can't either.

An undo also stops when something new needs a row that would go, such as a row in another table that points at a product the
merge added. In a table without a primary key, Branchkit can't tell which row became which. There it stops as soon as there
are more or fewer of a row than the merge left, also when you put one back yourself.

### Ids without a foreign key

Some columns hold the id of another row, but Postgres doesn't know that, as there is no foreign key. If that other row stays
behind, the id would point at the wrong one. Branchkit goes by the names of columns, like `product_id` or `created_by`, and
warns you before it writes.

If the warning is right, you can leave the table out with `--skip activity`. Or give the column a real foreign key, in a
migration. Then a new row stays behind only when the row it points at does.

### New rows that are in both databases

Two new rows with the same id and the same values count as one row, unless other new rows point at them. Rows that a
migration added to both databases also count as one when they got the same id. If they got different ids, a warning says that
one of the databases can have them twice.

### Migrations that were skipped

Before version 1.0, `drizzle-kit migrate` skips a migration that is older than the newest one a database has, without saying so.
That happens when you merge the code of two branches in another order than you made them. `merge` does tell you, and gives you a
command that runs it. You need `psql` for that.

If you changed tables by hand, without a migration, `merge` can't compare the data. It stops, and says which tables. The same
goes for a migration of [another tool than Prisma or Drizzle](prisma-and-drizzle.md#another-migration-tool), because Branchkit
can't read those.

### Copies of copies

If you made a branch from another branch, and merged that one first, the new one doesn't know that. Rows that both have are
one row if they are still the same. If one side changed them since, they stay behind. The same goes for a checkpoint from
before a merge, once you restore it.

If you replaced your dev database after a merge, with a promote of another branch or with a backup, it can lack rows that
this branch brought in. `branchkit sync` then asks about each of those rows, so you don't lose them.

### What it can't merge

- Large objects.
- Materialized views. A merge doesn't refresh them, so they show the data from before it. A warning says so.
- A sequence that no column takes its numbers from, such as one that your code asks for the next invoice number. Your dev
  database keeps its own, so it can give out a number that a merged row already has. A warning names each such sequence
  that the branch took a number from.
- A few kinds of tables, such as one with a trigger that is set to always run. It names the table, and `--skip` leaves it
  out.
- A table that may be [where Drizzle notes your migrations](prisma-and-drizzle.md#another-table-for-drizzles-migrations), when
  Branchkit knows none of the migrations in it.
- A branch database that an old version of Branchkit made, as it has no record of the data it began with. `branchkit reset`
  gives it one, and drops its changes.

### Tables that an old version remembered

Branchkit 0.7.0 and older remembered the tables of `--skip` in your own setup. Those still count, and every merge says so,
until you take `merge` out of `.git/branchkit.json`.

### In a script

Scripts and agents can use [`--json`](json-output.md#merge-and-sync). The [exit code](json-output.md#when-something-goes-wrong)
says when rows did not come over, or a conflict is open.
