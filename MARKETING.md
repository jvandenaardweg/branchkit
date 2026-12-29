# Texts to promote Branchkit

Use these when you post about Branchkit somewhere else, such as a news post, a mail or an entry in a list. Shorten them where
you have to, but keep the words for what Branchkit is. The words we use for the databases, and how we write, are in
[`.claude/rules/writing.md`](.claude/rules/writing.md).

- In a first announcement, Branchkit is "a new, free and open source command-line tool".
- Leave out the version and the commands. They change, and the docs have them.
- Write "PostgreSQL" where the readers do, such as on postgresql.org, and "Postgres" elsewhere.
- Link the name Branchkit to the homepage.
- Check the facts against [`docs/how-it-works.md`](docs/how-it-works.md) before you post, such as the versions of Postgres.

## What Branchkit is, in every length

### Tagline

> Database branching for your local Postgres

### One line

> Free, open source database branching for your local Postgres. Clone your dev database per git branch or worktree. Made for
> AI agents.

This is also the description of the repo on GitHub, so change both together.

### Short description, 50 words

> Branchkit is a free, open source command-line tool that brings database branching to your local Postgres. Every git branch
> or worktree can have its own copy of your database, data included, which you and your AI agents can change, diff and merge
> back without breaking each other’s work.

Where only one sentence fits, use the first.

### For a catalogue, 100 words

> Branchkit is a free, open source command-line tool that brings database branching to your local Postgres. Every git branch
> or worktree can have its own copy of your database, data included. A migration on one branch then no longer breaks the code
> on the others, also when several AI agents work at the same time.
>
> You can save a checkpoint before a risky change, see which tables, columns and rows are different, and merge changed rows back
> (experimental). It uses the Postgres server you already run, version 13 through 19, also in Docker, on macOS and Linux. It is
> for local development, not for production.

## An opening line for each reader

| Who reads it | Start with |
|---|---|
| People who run several AI agents | Worktrees give each agent its own files. Branchkit can give each one its own database too. |
| Prisma and Drizzle users | Switch branches without your migrations getting in each other’s way. |
| People who know Postgres well | `CREATE DATABASE ... TEMPLATE`, while your app stays connected. |
| Everyone with one dev database | Try a migration on a copy of your data, and go back if it goes wrong. |

## Title of a post

> Branchkit: open source database branching for your local Postgres

## Post

[Branchkit](https://branchkit.dev) is a free, open source command-line tool that brings database branching to your local
Postgres. Every git branch or worktree can have its own copy of your database, data included, which you and your AI agents can
change, diff and merge back without breaking each other’s work.

Git gives every branch its own version of the code, but on most computers all those branches still share one development
database. A git worktree doesn’t change that: it has its own files, but not its own database. Run a migration on one branch, and
the code on the others can break. With a few AI coding agents at work it gets worse: one agent renames a column, and another
goes looking for a bug that isn’t in its code.

With Branchkit you can have a database per branch. It makes a full copy of your development database and points your env file to
it, so whatever you do next stays on that branch. Before a risky migration you can save a checkpoint, and go back to it if
things go wrong. When you’re done, you can compare the two databases and see which tables, columns and rows are different. If
you want to keep the data, you can merge the changed rows back into your development database. Merging is still experimental, so
Branchkit shows what it will do before it writes anything.

It also helps you keep track. You can see which branch has which database, check which one your running app really uses, and
clean up the databases of branches that are gone. If you use Prisma or Drizzle, it shows which branch is missing a migration. AI
agents can do all of this too: Branchkit comes with a skill that teaches them to ask you first, before they change your shared
database.

All of this happens on the Postgres server you already run, without an extension or a background service. The copies are made
with `CREATE DATABASE ... TEMPLATE`. That doesn’t work while your app is connected to the original, so Branchkit keeps an idle
copy, brings it up to date and copies that one instead. Your app stays connected. On Postgres 18 and later, with a disk that
uses APFS, XFS or Btrfs, a new copy takes no extra space at first.

Branchkit works with Postgres 13 through 19, also in Docker, on macOS and Linux. It is made for local development, not for
production. You don’t need an account, and the license is Apache 2.0.

To try it, follow the [first steps in the documentation](https://branchkit.dev/docs). There you can also read [how it works
inside](https://branchkit.dev/docs/how-it-works). The source code is on [GitHub](https://github.com/jvandenaardweg/branchkit),
where questions and bug reports are [very welcome](https://github.com/jvandenaardweg/branchkit/issues).

## Answers to the first questions

**Why not a script?** A script can make the copy. Branchkit also brings that copy up to date first, points your env file to it,
shows what changed, merges rows back and cleans up after deleted branches.

**Is my data safe?** It stays on your computer. Branchkit asks before it replaces or drops a database, unless you turned on
automatic clean-up of deleted branches.

**Does it send anything?** No. Once a day it looks for a new version, and it sends nothing about you or your project.
[You can turn that off](docs/install.md#how-you-hear-about-a-new-version).

**Can I use it in production?** No, it is for local development.

**Does every copy take as much room as my database?** On Postgres 18 and later, with a disk that uses APFS, XFS or Btrfs, a copy
takes no extra room at first. Elsewhere every branch has a full copy.

**Do I need an AI agent?** No. You and your agents use the same commands.

**What can’t it do?** Merging is still experimental, and it doesn’t run on Windows. The rest is in the
[known limits](docs/how-it-works.md#known-limits).

## What we can claim

| We can say | Where it is written |
|---|---|
| Postgres 13 through 19, also in Docker, on macOS and Linux | [Install](docs/install.md) |
| Your app stays connected while a branch gets its copy | [Why there is a snapshot](docs/how-it-works.md#why-there-is-a-snapshot) |
| Works with any migration tool, and does more with Prisma and Drizzle | [Prisma and Drizzle](docs/prisma-and-drizzle.md) |
| Comes with a skill for Claude Code, Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot | [AI agents](docs/ai-agents.md) |
| Nothing runs in the background | [How Branchkit works](docs/how-it-works.md) |
| Free, no account, Apache 2.0 | [License](docs/license.md) |

Don’t claim what we can’t show: no numbers of users, no "fastest" or "best", and no quote from a user who didn’t give it.

## Who made it

> Branchkit is made by Jordy van den Aardweg, the founding engineer at a startup whose team runs multiple AI agents at once. The
> agents shared one dev database, so one agent’s migration could break the others’ work. That’s why Jordy built Branchkit.

More is on the [author page](https://branchkit.dev/blog/author).

## Pictures

| Picture | Size | For |
|---|---|---|
| [Share image](https://branchkit.dev/og.png) | 1200 × 630 | A post, or a form that asks for a cover |
| [Terminal](marketing/terminal.png) | 3200 × 1800 | A form that asks for a screenshot, or a post with room for one |
| [Icon](https://branchkit.dev/favicon.svg) | Any, it is an SVG | A form that asks for a logo |
| [Icon as PNG](https://branchkit.dev/apple-touch-icon.png) | 180 × 180 | A form that doesn’t take an SVG |

The terminal shows a real session, made easier to read: some lines are left out, the comments are added, and `branchkit ls` has
its last details in columns.

To change how it looks, edit [`draw-terminal.mjs`](marketing/draw-terminal.mjs) and run `node marketing/draw-terminal.mjs`. To
record the commands again, such as for a new version, run `marketing/record-session.sh` first.
