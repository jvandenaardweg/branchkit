# Compare a branch's database with your dev database

`branchkit diff` shows what is different in the Postgres database of a branch: new tables, other columns, and rows that were
added, changed or deleted. Use it to check your own work, or to see what an agent did. It only reads, so you can run it at any
moment.

It compares with your dev database, the one your main branch uses. In the output that is called `base`.

## See which tables differ

Run this on the branch:

```bash
branchkit diff
```

```text
add-sale compared with base

  TABLE     COLUMNS  ROWS
  products  same     1 new · 2 changed

Not compared: views, functions, triggers, sequences, row level security

One table: branchkit diff products
```

Here the branch `add-sale` added a product and lowered two prices. To see which prices, go on to the table, and then to one
row. If an agent did the work, you can also ask it what it changed in the data. It then runs these commands for you.

## See what changed in one table

Name the table. This example is on the branch `fix-tax`, which gave a column another name:

```bash
branchkit diff products
```

```text
products compared with base

  COLUMN     BASE                     THIS BRANCH
  net_price  –                        numeric(10,2), not null
  price      numeric(10,2), not null  –

  ROW           COLUMNS THAT DIFFER
  1    changed  net_price
  2    changed  net_price
  3    changed  net_price
  4    changed  net_price
```

With Prisma or Drizzle, it also names the migration that did it: `Migration  0005_rename_price is new`.

It lists 10 rows of each kind. For more, run `branchkit`, choose the branch and open the table there.

## Compare one row

Add the id of the row. Here is `add-sale` again:

```bash
branchkit diff products 2
```

```text
products 2 compared with base

  COLUMN  BASE   THIS BRANCH
  price   15.00  12.00

  The other 3 columns are the same.
```

When a primary key has more columns, give them as separate words.

## Compare another branch

Name the branch first. This works from any folder, also when the worktree of the branch is gone:

```bash
branchkit diff add-sale
branchkit diff add-sale products
```

On your main branch you always name one, because your main branch uses the dev database itself.

## When rows are only in your dev database

`diff` compares both databases as they are now, so it also shows what changed on the other side. A row that is `only in base`
was deleted on the branch, or came into your dev database after the branch was made.

- To bring such new rows into the branch, use [`branchkit sync`](merge.md#bring-your-dev-databases-changes-into-a-branch).
- To see only what the branch itself changed, run `branchkit merge --dry-run`.

## Use it in a script

`branchkit diff --json` prints the same three steps as [one JSON object](json-output.md#diff). For a table it has up to 1,000
rows of each kind, and the values are only in the step for one row. It exits with 0, whether something differs or not.

## Details

### Without a migration tool

`diff` compares the databases themselves, so it also works without Prisma or Drizzle. It then only leaves out the names of
the migrations.

### What it doesn't compare

- Views, materialized views, functions, triggers, sequences, partitions, collations and row level security.
- Large objects.
- The order of an enum's values.
- A second index that is the same as another.

The output ends with a line about the main ones, so that you don't take "No differences" for more than it is. A second
line names materialized views and large objects when one of the two databases has them.

### Tables where it only counts

It doesn't compare the rows of a table without a primary key, with another primary key in each database, or with more than
500,000 rows. It then says how many rows both have, such as `5,006 instead of 5,000`.

### Which rows count as changed

A row also counts as changed when it has a value in a column that only the branch has. The value that a new column gave every
row by default doesn't count, because otherwise a new `NOT NULL DEFAULT 0` would list the whole table.

`diff` can't tell which side is newer. Two new rows that got the same id in both databases show up as one changed row.
[Merging](merge.md#when-new-rows-have-the-same-id) does tell them apart.

### A branch and a table with the same name

`diff` then takes the table. To compare the table on another branch, write `branchkit diff add-sale --table products`.

### Large databases

It reads every table of both databases, so it can take a minute when they are large. On a terminal it shows which table it is
at.
