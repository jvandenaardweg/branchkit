# Set up a project and share its settings

`branchkit init` finds your dev database and saves what it found, so most projects need no other settings. This page is for
when it finds the wrong thing, when your app reads another variable, or when your whole team should get the same setup.

## Set up your project

Run this once, in the folder you cloned. It looks for your dev database, your migrations, your env file and the tools that copy
a database, and shows what it found. The base database is your dev database, the one that every copy starts from:

```bash
branchkit init
```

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

If this is right, press Enter. Otherwise press `e`, and change the database, the env file, the variable or the folder of the
tools. You can also allow a server on another computer there.

Then it makes the first copy, so your first `new` is fast. Next, [give a branch its own
database](README.md#give-a-branch-its-own-database).

To change the setup later, run `branchkit init` again.

### Set it up for your coding agent

The first time, `init` also asks this:

```text
? Do you use an AI coding agent?
It then asks you before its work touches the database: a branched database, or the shared one?
Yes installs the Branchkit skill and lets Claude Code run its safe commands without asking. It also puts a note in
AGENTS.md and CLAUDE.md, for you to commit.
❯ Yes, set it up
  Only the skill  changes nothing in this project
  No              `branchkit skill install` does it later
```

Say yes if you use one. The note tells every agent in the project to ask you first, also when it doesn't read the skill. The
safe commands are [those that can't lose anything](ai-agents.md#what-claude-code-may-run-without-asking), such as `new` and
`status`. Commit the note, and your team has it too.

## When your app reads another variable

`init` looks for `DATABASE_URL` first. When your env files don't have it, `init` takes the Postgres URL that they have under
another name, such as `POSTGRES_URL`, and uses that variable from then on. It also finds your dev database in separate
settings, such as `DB_HOST`, `DB_PORT` and `DB_DATABASE`, and in a connection string that is written as
`host=localhost dbname=shop_dev`. A new worktree then [gets those
settings too](env-files.md#when-your-app-reads-separate-settings).

When your env files have `DATABASE_URL` and your app reads another variable, tell Branchkit once. Press `e` in `init` and
change the variable, or name it:

```bash
branchkit init --env-key POSTGRES_URL
```

Branchkit needs that name because git ignores env files, so a new worktree has none. `branchkit new` then makes one, and has
to know which variable to write.

## See the setup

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

The last column says where each value comes from. This works while your server is down, and it never shows the connection
string.

You change the last two with `branchkit config set`: [auto-prune](clean-up.md#let-new-clean-up-by-itself) and [shared
ids](shared-ids.md).

## Share the settings with your team

The variable you chose is only in your own setup. So that your colleagues don't have to choose it too, put it in a file
called `branchkit.json`, in the top folder of the project, and commit it:

```json
{
  "envKey": "POSTGRES_URL"
}
```

`branchkit new` then works for your whole team. You can also have Branchkit write your own settings to that file. It keeps
what the file already has:

```bash
branchkit config share
```

All of these are optional:

| Setting | What it says |
|---|---|
| `envKey` | The variable that the app reads. |
| `envFile` | The env file that each worktree gets its URL in, such as `apps/web/.env.local`. Leave it out to have Branchkit find it. |
| `migrations` | The folder with the migrations that Branchkit compares, for a project where it finds the wrong one. |
| `merge` | The tables that every merge [leaves alone](merge.md#leave-tables-out): `{ "skip": ["audit"] }`. |

After the file starts to name another variable or env file, run `branchkit new` again in the worktrees that you have.

## Use another server or connection

### A server on another computer

Branchkit works with Postgres on your own computer, so it refuses a connection string with another host. If that host is a
container or a virtual machine of yours, `--allow-remote` or `branchkit init` accepts it.

When the host is the name of a Docker Compose service, such as `db`, only your containers know that name. Give `init --url`
the address on your own computer instead, such as `localhost:5432`.

### Encrypted connections

Connections are encrypted when the connection string asks for it, by the same rules as `psql`:

| In the connection string | What happens |
|---|---|
| `sslmode=require` | The connection is encrypted. |
| `sslmode=verify-ca` or `verify-full` | The server's certificate is checked too. |
| `sslmode=allow` or `prefer` | It connects without encryption, as these two are fine with that. |
| Nothing about it | `$PGSSLMODE` decides. |

`sslrootcert`, `sslcert` and `sslkey` name the files with the certificates. When the server can't do what is asked, Branchkit
stops. A full copy over an encrypted connection needs [`pg_dump` on your
computer](install.md#encrypted-connections-and-pg_dump).

## Set up without questions

In a script, or with `--json` or `--yes`, `init` asks nothing. You tell it what it can't find by itself:

```bash
branchkit init --yes --env-key POSTGRES_URL --env-path .env.local
```

It also takes `--url`, and `--no-snapshot` to leave the first copy to the first `new`. When something can't be used, it saves
nothing and exits with 2.

## Details

### How it finds your dev database

It takes the first of these that is there:

1. `--url`, when you give it.
2. The setup that `init` saved.
3. `$DATABASE_URL` in your shell. One that names the database of a branch is passed over.
4. `DATABASE_URL`, or the variable that you named, in an env file of the folder you cloned.
5. The env files of the packages in a monorepo, as long as they all name the same database.
6. Only for `init`: a Postgres URL under another name, a connection string that is written as
   `host=localhost dbname=shop_dev`, or separate settings such as `DB_HOST` and `DB_DATABASE`, in those env files. A variable
   with `TEST` in its name doesn't count. Neither does a setting that another variable fills in, such as `${DB_HOST}`, or
   one for another kind of database.

For the fourth, it reads the file that `branchkit.json` names, or else `.env`, `.env.local`, `.env.development.local`,
`.env.development` or `.envrc`. When your env files name several databases, `branchkit init` lists them to choose from.

`init` shows what it found before it saves it. Without questions, it says where the database is from:

```text
The base is shop_dev, found by DB_DATABASE in .env
```

The base is your dev database. A command other than `init` doesn't look in the sixth place: it tells you to run
`branchkit init` first.

### Where the setup is saved

The setup is in `.git/branchkit.json`. All worktrees share it, only you can read it, and it is never committed. If you delete
the file, Branchkit goes back to what it finds by itself.

You can skip `init`. The other commands then go by what they find, and `branchkit` without a command asks the same questions
until a setup is saved. Press `q` to skip those.

The first `new` in the folder you cloned saves the setup for you, because the env file there no longer always names your dev
database. `new` and `use-base` also save it when you give them a `--url` that no env file here has.

### What `init` doesn't accept

- A connection that fails.
- An env file that git tracks. If git would pick the file up, `init` adds a line to `.git/info/exclude`, and says so.
- A copy that Branchkit made, as your dev database.
- The database `postgres`, unless your app keeps its tables there.

When a URL names no database, `init` lists the ones on that server.

### When you change the database, env file or variable

After you switch to another dev database, the databases of the old one stay on the server, but they are not in the lists any
more. `init` names them.

After you switch to another env file or variable, `init` offers to move the URL in the worktrees that you have. It writes the
new line first and then removes the old one. If the old file is empty after that, it removes the file too. A variable that
another env file still sets is left alone, and so is a line that leads to another database.

It asks this only at the switch, so after a no the old lines are yours to remove.

When `init` runs without questions, it never edits the env file of a worktree. It prints a note on stderr with the lines that
you still have to change. Run `new` in such a worktree to write the new line, and remove the old one yourself.

### Which settings win

`branchkit.json` wins over your own setup, which stays as it is. `init` shows what comes from the file and doesn't offer to
change it. Only the tables for `merge` of both are added together.

A worktree goes by the copy of the file on its own branch, so a branch that renames the variable works right away. A branch
from before the file goes by the one on your main branch. Your dev database and the migrations are always looked up with the
copy on your main branch, so nobody else's branch decides which database that is.

### What can't be in `branchkit.json`

The file only has facts about the code. Your connection string, `--allow-remote`, `auto-prune`, `shared-ids` and the folder
of the tools are your own. In the file they do nothing, and a warning says so. The same goes for a setting that your version
doesn't know.

A value that can't be used is refused. That is so for an env file outside the project or in `.git`, and for a variable
without a word such as `URL` or `DATABASE` in its name.

Git has to ignore the file that `envFile` names for everyone, by a line in `.gitignore`. Without that line, `new` refuses to
write a password to it.

While the folder that `migrations` names has no migrations in it, `promote` and `merge` refuse. In a project with several
folders `promote` still refuses, as it can check only one.

The desktop app doesn't read `branchkit.json`.

### Connection strings that lead to two servers

The host and port have to be in the URL itself. Branchkit always refuses a string whose `?host=` or `?port=`, or your
`$PGHOST` or `$PGPORT`, would send its commands and `pg_dump` to different servers.
