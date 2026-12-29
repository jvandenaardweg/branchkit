# Point your app to the right database

Your app finds its database in a variable, usually `DATABASE_URL` in an env file. `branchkit new` points that
variable to the database of your branch, so most apps need no other change.

## Start your app on the right database

```bash
branchkit run -- npm run dev
```

`run` starts any command with the variables of the database that this branch uses. They win over the
env files, so this also works when your app reads another file than you think. Use it for migrations too:

```bash
branchkit run -- npx prisma migrate dev
```

On Prisma 8 that is `branchkit run -- npx prisma db migrate`. If you use a tool that brings in secrets, start that first, and
Branchkit last: `infisical run -- branchkit run -- npm run dev`.

To have the variables in your shell instead, for example from an `.envrc`:

```bash
eval "$(branchkit env)"
```

- `run` and `env` also set `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD` and `PGDATABASE`, as far as the URL says them. So a
  plain `psql` opens the database of the branch too. When the URL asks for encryption or turns it off, they set
  `PGSSLMODE` and the variables for the certificates as well.
- They leave all of these out when a setting of yours counts on something else in them, such as another `PGDATABASE`
  in `.env.test`, or a second URL without a role or without `sslmode`. A command that is `psql` or `pg_dump` itself always
  gets them.
- `run` passes the exit code on, and sets `PGAPPNAME` unless you did.
- In the folder you cloned, `run` starts the command unchanged on your main branch, and on a branch that uses your dev database. So
  you can put it in the `package.json` that you share. Only `psql`, `pg_dump` and the like, which read no env file, are led to your dev database there,
  unless your shell sets `PGDATABASE` or `PGSERVICE`.
- In a worktree, `run` also sets the variables when it uses your dev database. They then win over `.env.test` too, with a warning when
  that names another database.
- A package whose own env file names another database keeps that one, and `run` says so.

## What `new` changes in your env files

`branchkit new` looks through the env files of the worktree, also those of packages in a monorepo. Everything
that leads to your dev database, or to the database of another branch, then leads to the database of this branch.

It goes by the value and not by the name. So it finds a URL under any name, and separate parts such as `PGDATABASE` or
`DB_NAME`. Passwords, parameters, quotes and comments stay as they are.

It never touches a setting for another database or another server. That also goes for a test database that your tests still
have to make, such as `shop_dev_test`: then Branchkit goes by the setting, which is in `.env.test` or has `TEST` in its name.

Two kinds of files are not written:

- **A file that git tracks**, because the URL holds a password.
- **A link to a file outside the worktree**, as that is usually the `.env` of the folder you cloned.

`new` then writes the setting to `.env.local` beside it, and says so. That only helps an app that reads `.env.local`. Plain `dotenv`
reads only `.env`, and then you start the app with `branchkit run`.

### Which env file it writes to

Git ignores env files, so a new worktree has none. `new` writes the URL to the first of these that fits:

1. The file that you chose in `branchkit init`, or that [`branchkit.json`](#share-the-settings-with-your-team) names.
2. `.env`, when that is the only env file with the variable in the folder you cloned, and git ignores it in the worktree. Tools that
   read only `.env`, such as Prisma 7 and Drizzle with plain `dotenv`, then work without `run`.
3. The worktree's own `.env.development.local`, `.env.local` or `.envrc`.
4. A new `.env.local`.

A worktree that has the variable in one of the files of 3 keeps it there. When its own `.env` names another database, that line
stays, and `.env.local` overrides it. A package that has its settings in a `.env` in the folder you cloned gets them in a `.env`
too, when git ignores it.

Only you can read an env file that Branchkit makes. One that is there already keeps its permissions.

## Change the setup

```bash
branchkit init
```

It looks for your dev database, your migrations, your env file and the tools that copy a database. Then it shows what it found:

```text
shop  first-time setup

  Base database   shop_dev        localhost:5432, 7.8 MB, from .env
  Server          PostgreSQL 18   ✓ matching pg_dump found
  Migrations      Prisma          prisma/migrations
  Env file        .env            detected in each worktree, ignored by git
  Variable        DATABASE_URL

  Branch databases will be named  shop_dev_<branch>

? Use this setup?  [Enter] yes   [e] change something   [q] cancel
```

The base database is your dev database. Press Enter to save this, or `e` to change something first: the database, the env file, the variable, the folder of the
tools, or whether a server on another computer is allowed. Then it asks once whether you use an
[AI coding agent](ai-agents.md), and makes the first copy, so your first `new` is fast.

`branchkit` without a command starts with the same questions when no setup is saved yet, and `q` skips them. You can also skip `init`. The other commands then go by what they find. The first `new` in the folder you cloned saves the setup
for you, because the env file there no longer always names your dev database.

- The setup is saved in `.git/branchkit.json`. All worktrees share it, only you can read it, and it is never committed. Run `init` again to
  change it, or delete the file to go back to what Branchkit finds by itself.
- You can't save a connection that fails, or an env file that git tracks. For an env file that git would pick up, the summary says that it
  adds a line to `.git/info/exclude`.
- A URL that names no database lists the ones on that server. The copies that Branchkit made are never your dev database, and
  `postgres` only when your app keeps its tables there.
- When you switch to another dev database, it says which databases of the old one stay behind on the server. They are not
  in the lists any more.
- When you switch to another env file or variable, it offers to move the URL in the worktrees that you have. It writes the new
  line first and then removes the old one, and a file that held nothing else. It asks this only at the switch, so after a
  no the old lines are yours to remove. A variable that another env file still sets is left alone, and so is a line that leads to another database.
- `new` and `use-base` save the setup too when you give them a `--url` that no env file here has.

### See the setup

```bash
branchkit config
```

```text
shop  setup saved in .git/branchkit.json

  Base database     shop_dev           saved
  Server            localhost:5432     PostgreSQL 18
  Env file          .env               detected in this worktree
  Variable          DATABASE_URL       saved
  Migrations        Prisma             found in prisma/migrations
  pg tools          19                 inside Branchkit
  Remote hosts      refused            default
  Branch databases  shop_dev_<branch>  from the base's name
  Auto-prune        off                default
  Ids of new rows   per database       default
```

The last column says where each value comes from. This works while your server is down, and it never shows the connection string.
`branchkit config set` changes the last two: [auto-prune](clean-up.md#let-new-clean-up-by-itself) and
[shared ids](merge.md#share-ids-between-branches).

### Set up without questions

In a script, or with `--json` or `--yes`, `init` asks nothing. You tell it what it can't find by itself:

```bash
branchkit init --yes --env-key POSTGRES_URL --env-path .env.local
```

It also takes `--url`, and `--no-snapshot` to leave the first copy to the first `new`. When something can't be used, it saves nothing and
exits with 2. It never edits the env file of a worktree. After a switch of env file or variable it names the lines that stay, on
stderr: run `new` in a worktree to write the new line, and remove the old one yourself.

## Share the settings with your team

Most projects need no settings: Branchkit finds `DATABASE_URL` in your env file. If your app reads another variable, put its name in a
file called `branchkit.json`, in the top folder of the project, and commit it. Then `branchkit new` works for everyone who clones the
project:

```json
{
  "envKey": "POSTGRES_URL"
}
```

If you already set Branchkit up for yourself, it can write the file for you. What is there already stays:

```bash
branchkit config share
```

All of these are optional:

| Setting | What it says |
|---|---|
| `envKey` | The variable that the app reads. |
| `envFile` | The env file that each worktree gets its URL in, such as `apps/web/.env.local`. Leave it out to have Branchkit find it. Git has to ignore the file for everyone, by a line in `.gitignore`. Without that line, `new` refuses to write a password to it. |
| `migrations` | The folder with the migrations that Branchkit compares, in a project where it finds the wrong one. While there are none in it, `promote` and `merge` refuse. In a project with several folders `promote` still refuses, as it can check only one. |
| `merge` | The tables that every merge [leaves alone](merge.md#leave-tables-out): `{ "skip": ["audit"] }`. |

- **It wins over your own setup** in `.git/branchkit.json`, which stays as it is. `init` shows what comes from the file and
  does not offer to change it. The tables for `merge` of both are added together.
- **A worktree goes by the copy on its own branch.** So a branch that renames the variable works right away. A branch from before the file
  goes by the one on your main branch. Your dev database and the migrations are always looked up with the copy on your main branch: nobody
  else's branch decides which database that is.
- **It only has facts about the code.** Your connection string, `--allow-remote`, `auto-prune`, `shared-ids` and the folder of the tools are your
  own. In this file they do nothing, and a warning says so. The same goes for a setting that your version doesn't know. A value that can't be used is
  refused, such as an env file outside the project or in `.git`, or a variable without a word such as `URL` or `DATABASE` in its name.
- After the file starts to name another variable or env file, run `branchkit new` again in the worktrees that you have.
- Branchkit 0.5.0 and older don't read the file, and neither does the desktop app.

## How it finds your dev database

It takes the first of these that is there:

1. `--url`, when you give it.
2. The setup that `init` saved.
3. `$DATABASE_URL` in your shell. One that names the database of a branch is passed over.
4. `DATABASE_URL`, or the variable that you named, in an env file of the folder you cloned: the one that `branchkit.json` names, or else `.env`,
   `.env.local`, `.env.development.local`, `.env.development` or `.envrc`.
5. The env files of the packages in a monorepo, as long as they all name the same database. With several, `branchkit init` lists them to choose from.

### A server on another computer

Branchkit works with Postgres on your own computer, and refuses a connection string with another host. If that host is a container or a
virtual machine of yours, `--allow-remote` or `branchkit init` accepts it. When the host is the name of a Docker Compose service, such as
`db`, give `init --url` the address on your own computer instead, such as `localhost:5432`.

The host and port have to be in the URL itself. Branchkit always refuses a string whose `?host=` or `?port=`, or your `$PGHOST` or
`$PGPORT`, would send its commands and `pg_dump` to different servers.

### Encrypted connections

Connections are encrypted when the connection string asks for it, by the same rules as `psql`. `sslmode=require` encrypts. `verify-ca` and
`verify-full` also check the server's certificate, and `sslrootcert`, `sslcert` and `sslkey` name the files. Branchkit stops when the server can't do
what is asked. `allow` and `prefer` are fine without encryption, so with those it connects without. A string that says nothing leaves it to `$PGSSLMODE`.
