# Use Branchkit with Prisma and Drizzle

With `branchkit new`, a git branch gets its own Postgres database. You can run a migration there, while the other branches and
your dev database, the one your main branch uses, stay as they are. That much works with any migration tool. [Alembic](alembic.md) and
[Django](django.md) have a page of their own.

With Prisma and Drizzle, Branchkit does more. It reads which migrations are in your code and which ones ran on each database.
That makes a difference for these commands:

| Command | With Prisma and Drizzle | With another migration tool |
|---|---|---|
| [`branchkit ls`](find-branches.md#see-which-branch-is-missing-a-migration) and `status` | Show which branch is missing a migration. | Show nothing about migrations. |
| [`branchkit diff`](compare-databases.md) | Shows which tables changed, and names the new migration. | Shows which tables changed. |
| [`branchkit merge`](merge.md) and `sync` | Bring rows from one database to the other, also after a migration. | Stop when the tables changed since you made the branch's database. |
| [`branchkit promote`](promote.md) | Refuses to replace your dev database when the migrations of the branch don't match your main branch. | Warns that it can't check this. |

Branchkit finds your migrations by itself, so there is nothing to add to your project. It knows Prisma 7, Prisma 8, and
[Drizzle Kit 1.0 and the versions before it](#versions). You keep running your migrations with their own commands.

## Check your config once

Your config has to read the address of the database from the environment, because Branchkit gives each branch another one.
Most projects do that already:

| You use | Look in | For this |
|---|---|---|
| Prisma 7 | `prisma.config.ts` or `prisma7.config.ts` | `url: process.env["DATABASE_URL"]` |
| Prisma 8 | `prisma.config.ts` | `connection: process.env["DATABASE_URL"]!` |
| Drizzle | `drizzle.config.ts` | `url: process.env.DATABASE_URL!` |

**If the address itself is in that file, every migration runs on that database**, also when you start it with
`branchkit run`. That is usually your dev database. Branchkit can't see that, so change the file first.

## Run a migration on a branch

Make a branch, and give it its own database:

```bash
git checkout -b add-sale
branchkit new
```

Don't skip `branchkit new`. In the folder you cloned, a branch without its own database uses your dev database, and then the
migration runs there. `branchkit run` warns you about that, but it doesn't stop the migration. `branchkit status`
tells you which one the branch has.

Now change your schema as you always do. Then make the migration and run it, with `branchkit run --` before the command that
changes the database.

With Prisma 7, one command does both:

```bash
branchkit run -- npx prisma migrate dev --name add_sale
```

With Prisma 8, your schema is in `contract.prisma`, or still in `schema.prisma` if you came from Prisma 7. The first two
commands write the migration, and the last one runs it:

```bash
npx prisma contract emit
npx prisma migration plan --name add_sale
branchkit run -- npx prisma db migrate
```

With Drizzle, the first command writes the migration, and the second one runs it:

```bash
npx drizzle-kit generate --name add_sale
branchkit run -- npx drizzle-kit migrate
```

On a branch with its own database, `branchkit run` first says which one that is:

```text
npx runs on shop_dev_add_sale (DATABASE_URL, PGDATABASE)
```

To see what the migration did, compare the branch with your dev database, which Branchkit calls `base`:

```bash
branchkit diff
```

```text
add-sale compared with base

  TABLE     COLUMNS  ROWS
  products  1 new    same

  Migration  0001_add_sale is new
```

Drizzle Kit 1.0 puts the date in that name instead of a number, such as `20261229104215_add_sale`.

A coding agent does all of this by itself. It first asks you which database to use, before it changes your schema.

## Undo a migration

A migration can delete a column with everything in it, and Prisma and Drizzle can't bring that back. So before a migration
that you aren't sure about, commit your code and save a [checkpoint](checkpoints.md):

```bash
branchkit checkpoint save before-migration
```

If it goes wrong, go back to it:

```bash
branchkit checkpoint restore before-migration
```

Your tables, your rows and the list of migrations are now as they were. The files of the migration are still in your code, so
take those out too:

1. Delete the new files of the migration. `git status` lists them.
2. With Prisma 8 and with Drizzle Kit before 1.0, also put back the files that were there already, with
   `git checkout -- migrations` for Prisma 8 or `git checkout -- drizzle` for Drizzle.
3. Correct your schema, and make the migration again.

Without a checkpoint, `branchkit reset` [gives the branch a new copy](checkpoints.md#start-again-with-a-fresh-copy) of your
dev database. You then lose the rows that you changed on the branch.

These commands close the connections to the branch's database for a moment. If your app runs on it, you may have to start it
again.

## Bring the migration to your main branch

First commit the migration on your branch. If your main branch got a new migration in the meantime, [bring that one to your
branch](#when-both-branches-have-a-migration) before you go on. Then merge the code, in the folder you cloned:

```bash
git checkout main
git merge add-sale
```

Now run the migration on your dev database. On your main branch, `branchkit run` always uses that one:

| You use | Run this |
|---|---|
| Prisma 7 | `branchkit run -- npx prisma migrate dev` |
| Prisma 8 | `branchkit run -- npx prisma db migrate` |
| Drizzle | `branchkit run -- npx drizzle-kit migrate` |

That brings over the change to your tables, and not the rows that you added or changed on the branch. If you want those too,
[merge the data](merge.md) after this.

## Get the migration on your other branches

`branchkit ls` shows which branches don't have it yet, with `▼ 1 missing` in the last column. [The other words
there](find-branches.md#see-which-branch-is-missing-a-migration) are explained on another page.

Go to such a branch, or to its worktree. Get the code there with `git merge main`, and run the command from the table above
again. The branch keeps its own rows.

### When both branches have a migration

Say your main branch now has the migration of `add-sale`, and the branch `fix-tax` has one of its own. First commit your work
on `fix-tax`. If the migration of `add-sale` wasn't run on your dev database yet, [do that
now](#bring-the-migration-to-your-main-branch).

Then go back to `fix-tax`, and run `git merge main` there. When git reports a conflict in your schema, solve that one by hand:
normally you keep the changes of both.

With Prisma 7 and Drizzle Kit 1.0, that is all. Run `branchkit run -- npx prisma migrate dev` or
`branchkit run -- npx drizzle-kit migrate`, and it adds only the migration that was missing. When Drizzle Kit 1.0
stops and says that the two migrations conflict, for example because both add the same column, follow the steps for Drizzle below. The
command that it prints also deletes the migration that already ran on your dev database.

With Prisma 8 and with Drizzle Kit before 1.0, each migration builds on the one before it, so git also reports conflicts in the
files that they make. Don't solve those by hand, because the migrations could end up in the wrong order. Take the ones of your
main branch, and make the migration of `fix-tax` again.

With Prisma 8, the branch keeps its rows:

1. If you changed the `migration.ts` of `fix-tax` yourself, copy it first.
2. Replace the migrations of `fix-tax` by those of your main branch. If your config names other folders, use those:

   ```bash
   git checkout --no-overlay main -- migrations src/prisma/contract.json src/prisma/contract.d.ts
   ```

3. Make the migration again:

   ```bash
   npx prisma contract emit
   npx prisma migration plan --name fix_tax
   ```

4. Add the changes of your main branch to the database of `fix-tax`:

   ```bash
   branchkit run -- npx prisma db update
   ```

   When your main branch renamed or deleted a column, Prisma asks what to do with its values. For a renamed one, choose to
   rename it, or add the `--rename` that Prisma prints. Deleting it loses the values.
5. Commit the merge.

`db update` only changes the tables. When a migration of your main branch also changes rows with code of its own, run
`branchkit reset` and then `branchkit run -- npx prisma db migrate` instead of step 4. You then lose the rows that you changed on
the branch.

With Drizzle Kit before 1.0, or with 1.0 when it reports a conflict, the branch needs a new copy:

1. If you added SQL of your own to the migration of `fix-tax`, copy it first.
2. Replace the migrations of `fix-tax` by those of your main branch. If your config names another folder, use that one:

   ```bash
   git checkout --no-overlay main -- drizzle
   ```

3. Run `branchkit reset` on `fix-tax`. It replaces the database of the branch with a new copy of your dev database, so you lose
   the rows that you changed on the branch. You may have to start your app again.
4. Make and run the migration with [the commands for Drizzle](#run-a-migration-on-a-branch), and commit the merge.

## Details

### Changes without a migration

`prisma db push` (Prisma 7), `prisma db update` (Prisma 8) and `drizzle-kit push` change the tables without a migration. To try
something on a branch, you can use them with `branchkit run`, and `branchkit diff` shows the changed tables.

Three things don't work then:

- `branchkit ls` can't tell you which branch is missing the change.
- `branchkit merge` stops, because it can't compare rows when the tables changed without a migration.
- The next migration on that branch fails. Prisma 7 wants to reset the database, and Prisma 8 and Drizzle stop with an error.

So when you want to keep the change, make a migration of it. With Prisma 8, the branch keeps its rows:

1. Put back the files that `db update` changed, with `git checkout -- migrations`.
2. Your schema still has the change. Make and run the migration with [the commands for Prisma 8](#run-a-migration-on-a-branch).
   Prisma sees that the database already has the change, and says `Already up to date`.

With Prisma 7 and Drizzle:

1. Run `branchkit reset`. The branch gets a new copy of your dev database, so you lose the rows that you changed on the branch.
2. Your schema still has the change. Make and run the migration with [the commands for your
   tool](#run-a-migration-on-a-branch).

If your project has migrations, don't use these commands on your dev database. Every new branch is a copy of it, so the next
migration then fails there too. If your project has no migrations at all, merge the code and run the same command on your main
branch.

### The shadow database of Prisma 7

`prisma migrate dev` makes an empty database for a moment, to try your migrations. By default each run makes its own, so
branches don't get in each other's way.

If you set one yourself with `shadowDatabaseUrl`, all branches use that same one, as Branchkit leaves the setting alone. Two
migrations at the same time then fail with an error such as `P3006`. Take the setting out if you can, or run them one after the
other.

### Upgrade from Prisma 7 to Prisma 8

Upgrade your main branch first, with [Prisma's guide](https://www.prisma.io/docs/guides/upgrade-prisma-orm/postgresql). Put
`branchkit run --` before its `db sign` and `db migrate`, so that they run on your dev database. Prisma 8 starts a new list of
migrations in the folder `migrations`, and your rows stay as they are. If you keep both versions for a while, go on with
`branchkit run -- npx prisma7 migrate dev` until Prisma 8 takes over the migrations.

You don't have to upgrade all branches at once, and they keep their rows too. On a branch without a migration of its own:

1. Run `git merge main`, and then an install of your packages, such as `npm install`.
2. Run `branchkit run -- npx prisma db migrate`. Prisma sees which tables are already there, and only runs what is new.

On a branch that does have a migration, make that one again between those two steps:

```bash
npx prisma contract emit
npx prisma migration plan --name add_sale
```

Prisma makes it from your schema, and doesn't read your old migration. So if you renamed a column, it asks about that. If you
added SQL of your own, such as a statement that fills a column, copy it from the old `migration.sql` to the new `migration.ts`,
and run that file with `node`. Otherwise your dev database never gets it. Prisma can run that SQL on the branch a second time, so
write it so that this does no harm. After step 2, delete what is left in `prisma/migrations`.

Once your main branch has a new migration of Prisma 8, upgrade an older branch before you run `branchkit new` or `branchkit reset`
there. Its database is then a copy with a change that Prisma 7 doesn't know, so `prisma migrate dev` wants to reset it.

### Upgrade to Drizzle Kit 1.0

Drizzle Kit 1.0 keeps each migration in a folder of its own. After you install it, `npx drizzle-kit up` moves the migrations that
you have into such folders, and that gives them other names. Branchkit knows which ones are the same, so you don't have to upgrade
all branches at once.

Once your main branch is upgraded, a branch without a new migration only needs `git merge main`, and then an install of your
packages, such as `npm install`. A branch that does have one gets conflicts in git that way. So on that branch, do the upgrade
first:

1. Install the same version as on your main branch, and run `npx drizzle-kit up`.
2. Commit that, and run `git merge main`. The migrations that both branches have are now the same files.
3. Run `branchkit run -- npx drizzle-kit migrate`.

Once 1.0 has run migrations on a database, don't run any there with an older version. The older version doesn't write down their
names, and 1.0 then runs them a second time. The same goes for every copy of that database. So when your dev database is on 1.0,
upgrade an older branch before you run `branchkit new` or `branchkit reset` there. If it happened anyway, `promote` refuses, and
`merge` still brings over your rows once the migration ran on your dev database.

When 1.0 has run migrations on the database of a branch, and your main branch isn't upgraded yet, `branchkit ls` counts the
upgrade as a migration that is not on main. `promote` refuses until it is.

If you use shared ids, a branch database that you had before the upgrade can
[need one reset](shared-ids.md#rows-that-a-migration-adds). Merge its rows first, because `branchkit reset` drops them.

### Another table for Drizzle's migrations

Drizzle notes which migrations it ran in the table `drizzle.__drizzle_migrations`. If `migrations` in your `drizzle.config.ts`
names another table or schema, you don't have to tell Branchkit. It finds the table by the migrations in it that are also in your
code.

If none of them are, for example because you made all your migrations again, Branchkit can't tell that table from one of your
own. `branchkit ls` then shows your migrations as `pending`, and `promote` refuses. `merge` stops when something changed in that
table, and names it. To merge the other tables, add `--skip` with that name.

### Several folders with migrations

A project can have more than one folder with migrations for the same database, for example one of Prisma and one of Drizzle,
or of [Alembic](alembic.md) or [Django](django.md).
`merge`, `sync` and `diff` compare the migrations of all of them. When one ran on only one of the two databases, `merge` stops. It
names the migration, the command that runs it and where to run that. A folder of which nothing ran on either database can be for
another database, so `merge` says nothing about it.

With Prisma 7 in such a project, run `branchkit run -- npx prisma migrate deploy` where this page says `migrate dev`. When
`migrate dev` finds tables that another tool made, it wants to delete everything in the schema first. It asks before it does.

`ls` and `status` go by the migrations of one folder, and `status` names the others. Because of that, [`promote`
refuses](promote.md#when-it-refuses). To choose another folder, name it with `migrations` in
[`branchkit.json`](settings.md#share-the-settings-with-your-team).

### Versions

We tested this page with Prisma 7.10.1, Prisma 8.0.1, Drizzle Kit 0.31.11 and Drizzle Kit 1.0.0-rc.6. That last one is a release
candidate, so 1.0 itself can still turn out different. Prisma 8 needs Postgres 15 or newer.

### Another migration tool

Any tool that reads the address from the environment works, with `branchkit run --` before its command. The table at the top
of this page says what is different then. If you want to bring rows to your dev database with `branchkit merge`, do that
before you run a migration on the branch, because it stops after one that changes the tables.
