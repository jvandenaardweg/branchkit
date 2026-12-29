# Get started with Branchkit

Branchkit gives a git branch its own copy of your dev database, the one your main branch uses. You can change what you like
in that copy, and your other branches keep working. It uses the Postgres you already run on your computer, also in Docker.

## Install Branchkit

```bash
curl -fsSL https://branchkit.dev/install.sh | sh
```

You need macOS or Linux, git and a local Postgres. The script also adds a skill, so your coding agent knows how to use
Branchkit. [Install and update](install.md) says what else the script does.

## Set up your project

Run this once in your project:

```bash
branchkit init
```

It finds your dev database, shows what it found, and saves that when you press Enter. Then it makes the copy that your
branches start from. If it finds the wrong thing, or for a whole team, see [Settings](settings.md).

## Give a branch its own database

Make a branch, and then its database:

```bash
git checkout -b add-sale
branchkit new
```

```text
created shop_dev_add_sale
  a copy of shop_dev as of just now
  DATABASE_URL written to ~/code/shop/.env
  Restart your app, or start it with: branchkit run <command>
```

The first time, `new` also offers to add a git hook. Say yes, because your env file then follows when you [switch
branches](switch-branches.md).

Your env file now leads to the copy, so start your app again:

```bash
branchkit run -- npm run dev
```

## Work on several branches at once

One folder uses one database at a time. If you want two branches open side by side, or an agent in each, give every branch a
git worktree and run `branchkit new` in there:

```bash
git worktree add -b fix-tax ../shop-fix-tax
cd ../shop-fix-tax
branchkit new
```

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

To [see all of them](find-branches.md), run `branchkit ls`. To see which database your running app really uses, run
`branchkit check`.

In some output you see `base`. That is your dev database, the one that every copy starts from.

## Go back, keep or drop

What you do next depends on how the work went:

| You want to | Do this |
|---|---|
| Start again | `branchkit reset` gives the branch a fresh copy of your dev database. |
| Go back to a moment you chose | Save a [checkpoint](checkpoints.md) before a risky change, and restore it. |
| Get what is new in your dev database | `branchkit sync` [brings it into the branch](merge.md#bring-your-dev-databases-changes-into-a-branch), and keeps the branch's own changes. |
| Know what the branch did | [Compare it](compare-databases.md) with your dev database. |
| Keep its data | [Merge it](merge.md) into your dev database, or [replace all of that](promote.md) with the branch's. |
| Drop its database | `branchkit rm` does that, and the branch itself stays. |
| Clean up after deleted branches | `branchkit prune` [drops the databases](clean-up.md) they left behind. |

## What it doesn't do

Branchkit is for local development on macOS and Linux, not for production. Your data stays on your computer, and there is no
account. It copies databases, but it never writes a migration or runs one for you. [How it works](how-it-works.md) has the
other limits.

## Read on

- [Use Branchkit with AI agents](ai-agents.md): what your agent does by itself, and when it asks you.
- [Point your app to the right database](env-files.md): how your app finds the database of its branch.
- [Every command](commands.md) with its options, and [the JSON output](json-output.md) for scripts.
