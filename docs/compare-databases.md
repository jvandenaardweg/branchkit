# Compare a branch's database with your dev database

`branchkit diff` shows what a branch changed in its database: new tables, other columns, and rows that were added, changed or deleted. It compares that database with your dev
database, the one your main branch uses, as they both are now. It only reads, and it works without Prisma, Drizzle or another migration tool.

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

`base` is your dev database. The branch `add-sale` lowered two prices and added a product.

Rows can also be `only in base`. That is a row that the branch deleted, or one that your dev database got after the branch was made. To bring those into the branch, use
[`branchkit sync`](merge.md#bring-your-dev-databases-changes-into-a-branch). To see only what the branch itself changed, run `branchkit merge --dry-run`.

## See what changed in one table

Name the table. Here that is on the branch `fix-tax`, which gave a column another name:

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

With Prisma or Drizzle, `branchkit diff` also names the migration that did it: `Migration  0005_rename_price is new`.

It lists 10 rows of each kind. For more, run `branchkit`, choose the branch and open the table there.

A row is also `changed` when it has a value in a column that only the branch has. The value that a new column gave every row by default doesn't count. Otherwise a new `NOT NULL DEFAULT 0` would list
the whole table.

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

On your main branch you always name one, because your main branch uses the dev database itself. When a branch and a table have the same name, `diff` takes the table. Write
`--table products` to say which one is the table.

## What it doesn't compare

- Views, functions, triggers, sequences, partitions, collations and row level security. It also skips the order of an enum's values, and a second index that is the same as another. It ends with a line
  about the main ones, so that you don't take "No differences" for more than it is.
- The rows of a table without a primary key, with another primary key in each database, or with more than 500,000 rows. It then says how many rows both have, such as `5,006 instead of 5,000`.
- Which side is newer. Two rows that got the same id in both databases count as one changed row. [Merging](merge.md#when-new-rows-have-the-same-id) does tell them apart.

It reads every table of both databases, so it can take a minute when they are large. On a terminal it shows which table it is at.

## Use it in a script

`branchkit diff --json` prints the same three steps as [one JSON object](json-output.md), with up to 1,000 rows of each kind for a table, and long values in full for a row. Only a row has values in it. It
exits with 0, whether something differs or not.
