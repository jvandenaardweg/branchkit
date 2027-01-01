# Replace your dev database with a branch's database

`branchkit promote` replaces your dev database, the one your main branch uses, with a copy of a branch's database. It is the
simplest way to keep the data of a branch, when that is the only one with data to keep.

**What only your dev database had is gone from it afterwards.** Branchkit makes a backup first, so you can go back. If your
dev database or another branch has data that you want to keep too, [merge the branch](merge.md) instead.

![The same products table in two databases, main and add-sale. Before: add-sale changed the price of the notebook to 12.00, and main changed the price of the tape to 2.50. Merge copies the row of the notebook to main, and main keeps its own price of the tape. Sync copies the row of the tape to add-sale, and add-sale keeps its own price of the notebook. Promote replaces everything in main with a copy of add-sale. The backup has main as it was before that, with the tape at 2.50.](images/merge.svg "Merge and sync only bring over the rows that changed. Promote replaces your whole dev database, here called main, and keeps the old one as a backup.")

## Promote a branch

1. Merge the code of the branch into your main branch first. Its migrations don't have to run on your dev database, because
   the copy already has them.

2. Go back to the branch, with `git checkout add-sale` or in the folder of its worktree, and run this there. It shows the
   tables that differ and what you would lose. In this example, `base` is your dev database:

   ```bash
   branchkit promote
   ```

   ```text
   add-sale compared with base

     TABLE     COLUMNS  ROWS
     products  same     1 changed · 1 only in base

   Data: 1 table differs · 1 base row will be overwritten · 1 base row will be lost

   ? This REPLACES shop_dev with a copy of shop_dev_add_sale and disconnects its clients. shop_dev is backed up first. Continue? [y/N]
   ```

   The `Data` line also names tables whose rows were not counted, and every column that only your dev database has.

3. After your yes, the old database is kept as a backup:

   ```text
   promoted shop_dev_add_sale into shop_dev
     the old shop_dev is kept as shop_dev_bak_20261229081843
     To go back to it: branchkit undo
   ```

The branch keeps its database, and other branches stay as they are. The next `branchkit new` starts from the new dev
database.

If you ask your coding agent for a promote, it first names the rows that you would lose, and waits for your yes.

## Take a promote back

```bash
branchkit undo
```

Run this on your main branch, or on the branch that you promoted. It says what it takes back, and asks before it does anything.

If you merged a branch into your dev database after the promote, undo that merge first. Otherwise `undo` refuses, because its rows
would go too. When you want that, the error has a command that takes back all of it at once.

For a promote, it puts the backup back, and first makes a backup of what your dev database is by then. Like the promote itself, it closes
the connections to your dev database for a moment.

To put an older one back, or to drop a backup, run `branchkit`, select it and press `enter`.

## When it refuses

A promote brings the tables of the branch along, so the branch's database has to have the same migrations as your main
branch. It refuses, also with `--yes`, when a migration:

- is not merged yet
- is missing in the branch's database
- was not run yet
- is on origin, and not pulled

Merge, pull or run the migration first, and promote again. When Branchkit finds no Prisma, Drizzle, Alembic or Django there is nothing to
check, and it says so. It still refuses when Drizzle ran a migration on only one of the two databases. That happens when the
branch has the first migration of the project, so merge the code first. If your main branch has migrations already, Branchkit
didn't find them. Name their folder with `migrations` in [`branchkit.json`](settings.md#share-the-settings-with-your-team).

It can check only one folder with migrations, so in a project with
[several](prisma-and-drizzle.md#several-folders-with-migrations) it refuses and names them. Use [`merge`](merge.md) there, which
checks all of them.

## Details

### While it runs

Your dev database stays in use while the copy is made, and is then replaced in one step. Its connections close for a moment,
about 0.1 seconds. What was written while the copy was made is only in the backup.

When a promote fails or you stop it before that step, nothing has changed. After that step, Branchkit still has to renew [the
idle copy](how-it-works.md#why-there-is-a-snapshot) that new branches start from. `ctrl+c` waits for that, and a second
`ctrl+c` quits at once.

### Owners and permissions

What is in both databases keeps its owner and permissions (`GRANT`), and what the branch granted is added. What only a
superuser can set is named in a warning.

A `REVOKE` or a change of owner on the branch does not come along, so run it again on your dev database. Foreign servers,
languages and large objects belong to the role that promotes, without the permissions they had.

### Which migrations it compares with

In the folder you cloned, it compares with the migrations that are committed on your main branch, because the files there are
those of your branch.

Folders that git ignores don't count as a second folder with migrations. Those for another database than Postgres, such as
SQLite, don't either.

### With several branches

A second `promote` would replace what the first one brought in. So with several branches that have data to keep, use
[`merge`](merge.md).
