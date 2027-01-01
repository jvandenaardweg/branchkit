# Use Branchkit with Django

With `branchkit new`, a git branch gets its own Postgres database. You can run a migration of Django there, while the other
branches and your dev database, the one your main branch uses, stay as they are.

Branchkit finds your project by its `manage.py`, so there is nothing to add to it. It reads which migrations are in your apps and which ones
ran on each database. That makes a difference for these commands:

- [`branchkit ls`](find-branches.md#see-which-branch-is-missing-a-migration) and `status` show which branch is missing a migration.
- [`branchkit diff`](compare-databases.md) names the new migration.
- [`branchkit merge`](merge.md) and `sync` bring rows from one database to the other, also after a migration.
- [`branchkit promote`](promote.md) refuses to replace your dev database when the migrations of the branch don't match your main
  branch.

You keep running your migrations with `manage.py`.

## Check your settings once

Django has to read the address of the database from the environment, because Branchkit gives each branch another one. Many
projects do that in `settings.py` with `dj-database-url`, which reads `DATABASE_URL`:

```python
DATABASES = {"default": dj_database_url.config()}
```

Separate variables, such as `DB_HOST` and `DB_NAME`, work too, when they are in your env file ([how that works](env-files.md#when-your-app-reads-separate-settings)).

**If the name of the database itself is in `settings.py`, every migration runs on that database**, also when you start it with
`branchkit run`. That is usually your dev database. Branchkit can't see that, so change the file first.

## Run a migration on a branch

Make a branch, and give it its own database:

```bash
git checkout -b add-sale
branchkit new
```

Don't skip `branchkit new`. In the folder you cloned, a branch without its own database uses your dev database, and then the
migration runs there. `branchkit status` tells you which one the branch has.

Now change your models as you always do. Then make the migration and run it, both with `branchkit run --` before the command:

```bash
branchkit run -- python manage.py makemigrations
branchkit run -- python manage.py migrate
```

On a branch with its own database, `branchkit run` first says which one that is:

```text
python runs on shop_dev_add_sale (DATABASE_URL, PGDATABASE)
```

If you start Django with another tool, put that after `branchkit run --` as well, such as
`branchkit run -- uv run python manage.py migrate`.

To see what the migration did, compare the branch with your dev database, which Branchkit calls `base`:

```bash
branchkit diff
```

```text
add-sale compared with base

  TABLE         COLUMNS  ROWS
  shop_product  1 new    same

  Migration  shop.0002_product_sale is new
```

The name of a migration starts with its app, here `shop`.

A coding agent does all of this by itself. It first asks you which database to use, before it changes your models.

## Undo a migration

`branchkit run -- python manage.py migrate shop 0001` puts your tables back, but not the rows of a column or table that the migration deleted. So before
a migration that you aren't sure about, commit your code and save a [checkpoint](checkpoints.md):

```bash
branchkit checkpoint save before-migration
```

If it goes wrong, go back to it:

```bash
branchkit checkpoint restore before-migration
```

Your tables, your rows and the list of migrations are now as they were, so what you added after the checkpoint is gone. The file of the migration is still in your code, so delete
that too, correct your models, and make the migration again. Restoring closes the connections to the branch's database for a
moment. If your app runs on it, you may have to start it again.

## Bring the migration to your main branch

First commit the migration on your branch. If your main branch got a new migration in the meantime, [bring that one to your
branch](#when-both-branches-have-a-migration) before you go on. Then merge the code, in the folder you cloned, and run the migration
on your dev database. On your main branch, `branchkit run` always uses that one:

```bash
git checkout main
git merge add-sale
branchkit run -- python manage.py migrate
```

That brings over the change to your tables, and not the rows that you added or changed on the branch. If you want those too,
[merge the data](merge.md) after this. [Some rows that Django makes itself](#rows-that-django-makes-itself) can stay behind then.

## Get the migration on your other branches

`branchkit ls` shows which branches don't have it yet, with `▼ 1 missing` in the last column. Go to such a branch, or to its
worktree. Get the code there with `git merge main`, and run `branchkit run -- python manage.py migrate`. The branch keeps its own rows.

### When both branches have a migration

Say your main branch now has the migration of `add-sale`, and the branch `fix-tax` has one of its own in the same app. Both come after
the same migration, so after `git merge main` on `fix-tax`, Django stops with `Conflicting migrations detected`.

Solve the conflicts in your models first, when git reports any. Then let Django join the two, still on `fix-tax`:

```bash
branchkit run -- python manage.py makemigrations --merge
branchkit run -- python manage.py migrate
```

Django only runs the migration that was missing, so the branch keeps its rows. Commit the new file, and [bring it all to your main
branch](#bring-the-migration-to-your-main-branch).

Don't rename a migration that already ran to solve this. Django then runs it once more.

## Details

### Rows that Django makes itself

After a migration, Django adds rows for each new model to `django_content_type` and `auth_permission`. When your main branch and your
branch both got a new model, those rows can have other ids in the two databases. `branchkit merge` never changes an id, so it says that they
stay in the branch's database, because another row in your dev database has that id. You don't need them: your dev database has its own.

A row that points at one of those stays behind too, such as a permission that you gave to a group on the branch. Give that permission
again on your dev database.

### A package with migrations

Packages such as `django.contrib.auth` bring their own migrations, and Branchkit compares those as well. It only knows them from
the databases, because their files aren't in your repo. So a new version of a package shows up after you ran `migrate`.
Before that, `branchkit ls` doesn't say that a migration is still to be run, as it does for your own.

When such a migration ran on a branch, `promote` refuses until it also ran on your dev database. Merge the code first, and run
`branchkit run -- python manage.py migrate` on your main branch.

### Squashed migrations

Branchkit follows `replaces`, as Django does. A branch that ran the old migrations counts as having the squashed one.

### A migration that only your dev database has

When a branch without its own database runs a migration, that goes to your dev database. `branchkit ls` shows it there as `not on main`, until
its code is merged. Your other branches don't need it, so they can still be promoted. That replaces your dev database, so a migration that
only ran there is then gone from it.

### Two migrations with the same name

Django numbers migrations, so two branches can each make a `0002_alter_product_price` that does something else. `branchkit ls` then
shows the one of the branch as `not on main`, with `not the same file` behind its name in `status --json`, and `promote` refuses. Changing only a
comment in a migration makes no difference. When you get this after a merge of the code, delete the one of your branch, go back to a
checkpoint from before it, and make it again.

### A migration that you made again

When you delete a migration that already ran on the branch and make another one, the database still has the old one, and Django
stops with an error such as `column "sale" of relation "shop_product" already exists`. `branchkit ls` shows the old one as `not on
main`, and `merge` and `promote` refuse. Go back to a checkpoint from before it, or run `branchkit reset`. That gives the branch a [new copy
of your dev database](checkpoints.md#start-again-with-a-fresh-copy), so you lose the rows that you changed on the branch.

### Where your migrations are

Branchkit looks for a `manage.py` of Django and the folders called `migrations` below it, in files that git doesn't ignore. It reads the files
and never starts Django. Apps that your settings don't name are left out, such as one that is only there for tests. A folder with
another name, which `MIGRATION_MODULES` can point to, isn't read. Its migrations then count as those of a package.

If your settings name SQLite or another database, and nothing in them points to Postgres or the environment, Branchkit doesn't check your
migrations.

If your project has more than one `manage.py`, or migrations of another tool, `merge`, `sync` and `diff` [compare all of
them](prisma-and-drizzle.md#several-folders-with-migrations). `promote` refuses.

### A schema for each tenant

With a package such as `django-tenants`, every schema has its own list of migrations. `promote` compares all of them. `merge` can't bring over
rows after a migration, because it runs `migrate` and not `migrate_schemas`.

### Versions

We tested this page with Django 6.1.4, psycopg 3 and dj-database-url.
