# Get started with Branchkit

Branchkit gives a git branch its own copy of your dev database, the one your main branch uses. You can
change what you like in that copy, and your other branches keep working. It uses the Postgres you
already run on your computer, also in Docker.

## Install Branchkit

```bash
curl -fsSL https://branchkit.dev/install.sh | sh
```

You need macOS or Linux, git and a local Postgres. The script also adds a skill, so your coding agent
knows how to use Branchkit. [What the script does](install.md) is on its own page.

## Set up your project

Run this once in your project:

```bash
branchkit init
```

It finds your dev database, shows what it found, and saves that when you press Enter. Then it makes the
copy that your branches start from.

## Give a branch its own database

```bash
git checkout -b add-sale
branchkit new
branchkit run -- npm run dev
```

`branchkit new` makes the copy and points your env file to it:

```text
created shop_dev_add_sale
  a copy of shop_dev as of just now
  DATABASE_URL written to ~/code/shop/.env
  Restart your app, or start it with: branchkit run <command>
```

`branchkit run` starts your app on that copy. Say yes to the git hook that `new` offers. Your env file
then follows when you [switch branches](switch-branches.md).

With git worktrees, run `branchkit new` in the worktree instead. Every worktree then has a database of
its own, and they can all run at the same time.

## See which database you use

```bash
branchkit status
```

```text
This branch has its own database: shop_dev_add_sale

  Branch       add-sale
  Copied from  shop_dev, just now
  Migrations   ✓ same migrations
  App          none connected
```

To [see all of them](find-branches.md), run `branchkit` on its own.

## Go back, keep or drop

- **Something went wrong?** `branchkit reset` gives the branch a fresh copy of your dev database. To go
  back to a moment of your own, save a [checkpoint](checkpoints.md) first.
- **Want to know what the branch did?** [Compare it](compare-databases.md) with your dev database.
- **Want to keep its data?** [Merge it](merge.md) into your dev database.
- **Done with it?** `branchkit rm` drops the database of the branch. The branch itself stays. Databases
  of branches that you deleted are [cleaned up](clean-up.md) with `branchkit prune`.

## What it doesn't do

Branchkit is for local development on macOS and Linux, not for production. Your data stays on your
computer, and there is no account. It copies databases, but it never writes a migration or runs one for you.
[How it works](how-it-works.md) has the other limits.

## Read on

- [Use Branchkit with AI agents](ai-agents.md): what your agent does by itself, and when it asks you.
- [Point your app to the right database](env-files.md): which env file changes, and the settings for your team.
- [Every command](commands.md), with its options, and [the JSON output](json-output.md) for scripts.
