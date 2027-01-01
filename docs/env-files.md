# Point your app to the right database

Your app finds its Postgres database in a variable, usually `DATABASE_URL` in an env file. `branchkit new` points that
variable to the database of your branch, so most apps need no other change. This page shows how to start your app on that
database, and what `new` changes in your files.

## Start your app on the right database

Put `branchkit run` before the command that starts your app:

```bash
branchkit run -- npm run dev
```

`run` starts the command with the variables of the database that this branch uses. Those win over your env files, so it also
works when your app reads another file than you think. Your coding agent starts what needs the database this way too.

In the folder you cloned, a branch without its own database uses your dev database. `run` still starts the command then, but it
[warns you first](switch-branches.md#branches-that-dont-need-a-database).

### Start migrations on the right database

Migrations have to go to the same database, so start those with `run` too:

```bash
branchkit run -- npx prisma migrate dev
```

Prisma 8 and Drizzle have [other commands](prisma-and-drizzle.md#run-a-migration-on-a-branch), and so do
[Alembic](alembic.md#run-a-migration-on-a-branch) and [Django](django.md#run-a-migration-on-a-branch). With all of them, the config
has to [read the address from the environment](prisma-and-drizzle.md#check-your-config-once), such as
`process.env.DATABASE_URL`. If an address is typed into the file, your migrations go to that one.

### With a tool that brings in secrets

Start that tool first, and Branchkit last:

```bash
infisical run -- branchkit run -- npm run dev
```

### In your shell

If you want the variables in the shell itself, for example from an `.envrc`, use `env`:

```bash
eval "$(branchkit env)"
```

Because `run` and `env` also set variables such as `PGHOST` and `PGDATABASE`, a plain `psql` then opens the database of the
branch too. In a few cases [they leave those out](#which-variables-run-and-env-set).

### With Rails

Rails uses `DATABASE_URL` for your tests too, and tests replace the rows in the database that they get. So give them an address of
their own first, with a `url` under `test:` in `config/database.yml`:

```yaml
test:
  <<: *default
  database: shop_test
  url: postgresql:///shop_test
```

The host, the user and the password still come from `default`. **Without that line, tests that you start with `branchkit run` erase
the data of your branch, or of your dev database.** When it's missing, `branchkit new` shows you what to add.

A new Rails project has no `DATABASE_URL`, so give Branchkit the address of your dev database once:

```bash
branchkit init --url postgres://postgres:postgres@localhost:5432/shop_dev
```

After that, start your app and your migrations with `branchkit run`:

```bash
branchkit run -- bin/rails server
branchkit run -- bin/rails db:migrate
```

### With Phoenix

A new Phoenix project has the name of its database typed in, so it doesn't look at `DATABASE_URL`. Add the `url` line to
`config/dev.exs`, or your migrations still change your dev database:

```elixir
config :shop, Shop.Repo,
  database: "shop_dev",
  url: System.get_env("DATABASE_URL"),
```

Also add `.env.local` to `.gitignore`, because `branchkit new` writes the address of your branch's database there. Give Branchkit the
address of your dev database with `branchkit init --url`, as with Rails. Then start your app and your migrations with
`branchkit run`:

```bash
branchkit run -- mix phx.server
branchkit run -- mix ecto.migrate
```

`mix test` keeps using the database in `config/test.exs`.

## What `new` changes in your env files

`branchkit new` looks through all env files of your worktree, also those of packages in a monorepo. Every setting that leads
to your dev database, or to the database of another branch, then leads to the database of this branch.

In the files that are there, it goes by the value and not by the name. So it finds a URL under any name, a connection string
that is written as `host=localhost dbname=shop_dev`, and separate parts such as `PGDATABASE` or `DB_NAME`. Only for a new env
file does it need [the name of your variable](settings.md#when-your-app-reads-another-variable). Passwords, parameters, quotes
and comments stay as they are.

A setting for another database or another server is never touched. That includes a test database, such as `shop_dev_test`.
But [`run` overrides `.env.test`](#tests-with-their-own-database). And `new` says so when the other server is
[the one that a container sees](#when-your-app-runs-in-a-container).

### When your app reads separate settings

Some apps don't read a URL. They read the name of the database, the host and the login from a setting each, such as
`DB_DATABASE`, `DB_HOST` and `DB_PASSWORD`. A new worktree has none of those. So `new` writes the name of this branch's
database there, and copies the other ones from the env files of the folder you cloned:

```bash
branchkit new
```

```text
.env: DB_DATABASE, DB_CONNECTION, DB_HOST, DB_PORT, DB_USERNAME, DB_PASSWORD → shop_dev_add_login
created shop_dev_add_login
  a copy of shop_dev as of just now
  DATABASE_URL written to ~/code/shop-add-login/.env
  Restart your app, or start it with: branchkit run <command>
```

It copies each line as it is, with its quotes, and a variable that such a line uses. A setting that the worktree has already
stays as it is. Nothing else comes along, such as the key of another service.

What is in your `.env` goes in the worktree's `.env`, because your app looks for it there. These lines hold your password, so
`new` copies them only to a file that git ignores. Nothing is copied from or to an `.envrc`: there it writes only the name of
the database.

A connection string that is written as `host=localhost dbname=shop_dev` comes along too, whole and under its own name, with
the database of this branch in it. It goes in the worktree's `.env` when git ignores that file, and otherwise in the env file
that gets `DATABASE_URL`. That can be an `.envrc`.

### When your app runs in a container

An app in a container reaches your Postgres by another name than you do, such as `db` in Docker Compose. Branchkit can't
tell whether a setting with such a host is for the same server. So `new` leaves that setting as it is, and says so:

```text
note: DATABASE_URL in .env was left alone: it leads to shop_dev on the host "db"
```

A container that reads that line keeps using your dev database. To give it the database of this branch, change the name in
that line yourself, here to `shop_dev_add_sale`. `branchkit status` shows the line for as long as it names your dev database
or the database of another branch.

### Files that it doesn't write

Two kinds of files stay as they are:

- A file that git tracks, because the URL holds a password.
- A link to a file outside the worktree, because that is usually the `.env` of the folder you cloned.

`new` then writes the setting to `.env.local` beside it, and says so. An app that reads only `.env`, as plain `dotenv` does,
doesn't see that file. Start such an app with `branchkit run`.

### Which env file it writes to

Git ignores env files, so a new worktree has none. `new` writes the URL to the first of these that fits:

1. The file that you chose in `branchkit init`, or that [`branchkit.json`](settings.md#share-the-settings-with-your-team)
   names.
2. `.env`, when that is the only env file with the variable in the folder you cloned, and git ignores it. When no env file
   there has the variable, a `.env` counts that names a database in a setting of its own, such as `DB_DATABASE`.
3. The worktree's own `.env.development.local`, `.env.local` or `.envrc`.
4. A new `.env.local`.

The second one is there for tools that read only `.env`, such as Prisma 7 and Drizzle with plain `dotenv`. They then work
without `run`.

## Details

### Which variables `run` and `env` set

Next to your own variable, they set `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD` and `PGDATABASE`, as far as the URL says them.
If the URL asks for encryption or turns it off, they also set `PGSSLMODE` and the variables for the certificates.

These `PG…` variables can get in the way of a setting of yours, such as another `PGDATABASE` in `.env.test`, or a second
connection string without a role or without `sslmode`. Then `run` and `env` leave all of them out. Only a command that is
`psql` or `pg_dump` itself always gets them.

`run` also sets `PGAPPNAME`, unless you did, and it passes on the exit code of your command.

### `run` on a branch without its own database

In the folder you cloned, `run` starts your command unchanged when the branch uses your dev database. So you can put it in
the `package.json` that you share with your team.

Commands such as `psql` and `pg_dump` don't read an env file. So for those commands, `run` does set the variables of your dev
database, unless your shell already sets `PGDATABASE` or `PGSERVICE`.

In a worktree, `run` always sets the variables, also for your dev database.

### Tests with their own database

Real variables win over `.env.test`. So on a branch with its own database, and in every worktree, tests that you start with
`branchkit run` don't use the database in that file. `run` warns you when `.env.test` names another database. To have your
tests use the database in `.env.test`, start them without `run`. Rails needs [a line in its
own config](#with-rails).

### Packages with a database of their own

If the env file of a package names another database, the package keeps that one, and `run` says so.

### Test databases that don't exist yet

Some tests make their own database when they start. Branchkit also leaves the setting for such a database alone, although the
database isn't there yet. It recognizes the setting because it is in `.env.test`, or because its name has `TEST` in it.

### A worktree that already has env files

If the worktree has the variable in one of the files of step 3, it stays there. When its own `.env` names another database,
that line stays, and `.env.local` overrides it. A package that has its settings in a `.env` in the folder you cloned gets
them in a `.env` too, when git ignores it.

Only you can read an env file that Branchkit makes. One that is there already keeps its permissions.
