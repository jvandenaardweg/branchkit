# Use Branchkit with Alembic

With `branchkit new`, a git branch gets its own Postgres database. You can run a migration of Alembic there, while the other
branches and your dev database, the one your main branch uses, stay as they are.

Branchkit finds your migrations by itself, also those of Flask-Migrate, so there is nothing to add to your project. It reads which
ones are in your code and which ones ran on each database. That makes a difference for these commands:

- [`branchkit ls`](find-branches.md#see-which-branch-is-missing-a-migration) and `status` show which branch is missing a migration.
- [`branchkit diff`](compare-databases.md) names the new migration.
- [`branchkit merge`](merge.md) and `sync` bring rows from one database to the other, also after a migration.
- [`branchkit promote`](promote.md) refuses to replace your dev database when the migrations of the branch don't match your main
  branch.

You keep running your migrations with Alembic's own commands.

## Check your config once

Alembic has to read the address of the database from the environment, because Branchkit gives each branch another one. Most
projects do that in `env.py`, in the folder with your migrations:

```python
config.set_main_option("sqlalchemy.url", os.environ["DATABASE_URL"].replace("%", "%%"))
```

Separate variables, such as `POSTGRES_HOST` and `POSTGRES_DB`, work too, and so does a driver in the address, such as
`postgresql+psycopg://`. Branchkit keeps that driver.

**If the address itself is in `alembic.ini` or `env.py`, every migration runs on that database**, also when you start it with
`branchkit run`. That is usually your dev database. Branchkit can't see that, so change the file first.

## Run a migration on a branch

Make a branch, and give it its own database:

```bash
git checkout -b add-sale
branchkit new
```

Don't skip `branchkit new`. In the folder you cloned, a branch without its own database uses your dev database, and then the
migration runs there. `branchkit status` tells you which one the branch has.

Now change your models as you always do. Then make the migration and run it, both with `branchkit run --` before the command. Alembic
also needs the database to make one, because it compares that with your models:

```bash
branchkit run -- alembic revision --autogenerate -m "add sale"
branchkit run -- alembic upgrade head
```

On a branch with its own database, `branchkit run` first says which one that is:

```text
alembic runs on shop_dev_add_sale (DATABASE_URL, PGDATABASE)
```

If you start Alembic with another tool, put that after `branchkit run --` as well, such as
`branchkit run -- uv run alembic upgrade head`. With Flask-Migrate, the commands are `branchkit run -- flask db migrate -m "add sale"` and
`branchkit run -- flask db upgrade`.

To see what the migration did, compare the branch with your dev database, which Branchkit calls `base`:

```bash
branchkit diff
```

```text
add-sale compared with base

  TABLE     COLUMNS  ROWS
  products  1 new    same

  Migration  d0a570bfb160_add_sale is new
```

A coding agent does all of this by itself. It first asks you which database to use, before it changes your models.

## Undo a migration

`alembic downgrade` puts your tables back, but not the rows of a column or table that the migration deleted. So before a
migration that you aren't sure about, commit your code and save a [checkpoint](checkpoints.md):

```bash
branchkit checkpoint save before-migration
```

If it goes wrong, go back to it:

```bash
branchkit checkpoint restore before-migration
```

Your tables, your rows and the list of migrations are now as they were. The file of the migration is still in your code, so delete
that too, correct your models, and make the migration again. Restoring closes the connections to the branch's database for a
moment. If your app runs on it, you may have to start it again.

## Bring the migration to your main branch

First commit the migration on your branch. If your main branch got a new migration in the meantime, [bring that one to your
branch](#when-both-branches-have-a-migration) before you go on. Then merge the code, in the folder you cloned, and run the migration
on your dev database. On your main branch, `branchkit run` always uses that one:

```bash
git checkout main
git merge add-sale
branchkit run -- alembic upgrade head
```

That brings over the change to your tables, and not the rows that you added or changed on the branch. If you want those too,
[merge the data](merge.md) after this.

## Get the migration on your other branches

`branchkit ls` shows which branches don't have it yet, with `▼ 1 missing` in the last column. Go to such a branch, or to its
worktree. Get the code there with `git merge main`, and run `branchkit run -- alembic upgrade head`. The branch keeps its own rows.

### When both branches have a migration

Say your main branch now has the migration of `add-sale`, and the branch `fix-tax` has one of its own. Both come after the same
migration, so after `git merge main` on `fix-tax`, Alembic stops with `Multiple head revisions are present`.

Solve the conflicts in your models first, when git reports any. Then let Alembic join the two, still on `fix-tax`:

```bash
alembic merge heads -m "merge add sale"
branchkit run -- alembic upgrade head
```

Don't change `down_revision` in a migration that already ran to solve this. Alembic then thinks that the one from your main branch ran
too, and so does Branchkit.

`alembic merge heads` only runs the migration that was missing, so the branch keeps its rows. Commit the new file, and [bring it all to your main
branch](#bring-the-migration-to-your-main-branch).

## Details

### A migration that you made again

When you delete a migration that already ran on the branch and make another one, the database still has the old one, and Alembic
stops with `Can't locate revision`. `branchkit ls` shows the old one as `not on main`, and `merge` and `promote` refuse. Go back to
a checkpoint from before it, or run `branchkit reset`. That gives the branch a [new copy of your dev
database](checkpoints.md#start-again-with-a-fresh-copy), so you lose the rows that you changed on the branch.

### Several heads that you keep

If your project always has more than one head, run its migrations with `alembic upgrade heads`. `merge` runs `alembic upgrade head`, which
refuses then, so it can't bring over rows after a migration.

### Another table for Alembic's versions

Alembic notes where a database is in the table `alembic_version`. If `version_table` or `version_table_schema` in your `env.py` names
another one, you don't have to tell Branchkit. It finds the table by the migrations in it that are also in your code.

### Where your migrations are

Branchkit looks for a folder with a `script.py.mako` and a folder `versions`, which `alembic init` and `flask db init` make, and needs
at least one migration in `versions` itself. If your config has more folders with `version_locations` or
`recursive_version_locations`, Branchkit doesn't read those, and `promote` refuses. Use `merge` instead. When all migrations are in
such a folder, Branchkit doesn't see that you use Alembic, and `promote` only warns.

If your project has more than one folder with migrations, also of another tool, [the same goes as for Prisma and
Drizzle](prisma-and-drizzle.md#several-folders-with-migrations).

### Versions

We tested this page with Alembic 1.20.1, SQLAlchemy 2.1.10 and Flask-Migrate 4.1.0.
