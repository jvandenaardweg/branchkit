# How we promote Branchkit

Start here when you write about Branchkit somewhere else: a news post, a mail, or a form for a list of tools. The texts in
quotes are ready to copy. Shorten them where you have to, but keep the words for what Branchkit is.

## Before you post

- Call it "a new, free and open source command-line tool" in a first announcement. After that, leave out "new".
- Write "PostgreSQL" where the readers do, such as on postgresql.org, and "Postgres" everywhere else.
- Link the first "Branchkit" to [the homepage](https://branchkit.dev).
- Leave out the version and the commands. They change, and the docs have them.
- Say only what we can show. [The facts](#facts-and-where-they-come-from) are below. We have no numbers of users to share, we
  don't say "fastest" or "best", and we only quote people who said it.

For anything you write yourself, [`.claude/rules/writing.md`](.claude/rules/writing.md) has our words for the databases and how
we write.

## Describe it

Take the longest one that fits. Each one repeats the one before it and adds something, so when you change one, change the others
with it.

**A few words**, for a list or newsletter that shows the name next to it

> Local Postgres branching

**A tagline**

> Database branching for your local Postgres

**One line**, which is also the description on GitHub, so change both together

> Free, open source database branching for your local Postgres. Clone your dev database per git branch or worktree. Made for AI
> agents.

**A short description**, for most places

> Branchkit is free, open source database branching for your local Postgres. It’s a command-line tool that clones your dev
> database per git branch or worktree, data included, so you and your AI agents can change, diff and merge data back without
> breaking each other’s work.

**A longer description**, for a catalogue

> Branchkit is free, open source database branching for your local Postgres. It’s a command-line tool that clones your dev
> database per git branch or worktree, data included, so you and your AI agents can change, diff and merge data back without
> breaking each other’s work.
>
> Each clone is a full copy on the Postgres server you already run, and your env file points to it. Change what you like there,
> and save a checkpoint before a risky migration. Diff it with your dev database to see which tables, columns and rows are
> different, and merge the rows you want to keep. Your AI agents get a skill that teaches them to do the same, and to ask you
> before they touch your shared database. For local development with Postgres 13 through 19, on macOS and Linux.

## Write a post

Open with the line that fits your readers:

| Readers | Opening line |
|---|---|
| Run several AI agents | Worktrees give each agent its own files. Branchkit can give each one its own database too. |
| Use Prisma or Drizzle | Switch branches without your migrations getting in each other’s way. |
| Know Postgres well | `CREATE DATABASE ... TEMPLATE`, while your app stays connected. |
| Share one dev database between branches | Try a migration on a copy of your data, and go back if it goes wrong. |

This is a full post, for readers of any kind. Its title:

> Branchkit: open source database branching for your local Postgres

And its text:

> [Branchkit](https://branchkit.dev) is free, open source database branching for your local Postgres. It’s a command-line tool
> that clones your dev database per git branch or worktree, data included, so you and your AI agents can change, diff and merge
> data back without breaking each other’s work.
>
> Git gives every branch its own code, but on most computers all those branches still share one dev database. A git worktree has
> its own files, but it uses that same database too. So when you run a migration on one branch, the code on the others can
> break. With a few AI agents at work it gets worse: one agent renames a column, and another goes looking for a bug that isn’t
> in its code.
>
> With Branchkit, a branch gets its own clone of that database. Each clone is a full copy on the Postgres server you already
> run, and your env file points to it, so whatever you change there stays on that branch. Save a checkpoint before a risky
> migration, and you can go back to it if things go wrong.
>
> When you’re done, diff the clone with your dev database to see which tables, columns and rows are different. If you want to
> keep some of that data, merge those rows back. Branchkit shows what a merge will do before it writes anything.
>
> Your AI agents can do all of this too. Branchkit comes with a skill that teaches them how, and to ask you before they touch
> your shared database. And when there are many branches, you can see which one has which database, check which database your
> running app really uses, and clean up after branches that are gone. If you use Prisma or Drizzle, you also see which branch is
> missing a migration.
>
> Branchkit needs no extension and no background service. It makes the clones with `CREATE DATABASE ... TEMPLATE`, which doesn’t
> work while your app is connected to the original. That’s why it keeps an idle copy, brings it up to date and clones that one
> instead, so your app stays connected. On Postgres 18 and later, with a disk that uses APFS, XFS or Btrfs, a new clone takes no
> extra space at first.
>
> Branchkit works with Postgres 13 through 19, also in Docker, on macOS and Linux. It is made for local development, not for
> production. You don’t need an account, and the license is Apache 2.0.
>
> You can see how it works on [branchkit.dev](https://branchkit.dev), and try it with the [first steps in the
> documentation](https://branchkit.dev/docs). For the details, read [how it works
> inside](https://branchkit.dev/docs/how-it-works). The source code is on [GitHub](https://github.com/jvandenaardweg/branchkit),
> and questions and bug reports are [very welcome](https://github.com/jvandenaardweg/branchkit/issues) there.

If the place asks who made it, or the post needs a line about that:

> Branchkit is made by Jordy van den Aardweg, the founding engineer at a startup whose team runs several AI agents at once. The
> agents shared one dev database, so one agent’s migration could break the others’ work. That’s why Jordy built Branchkit.

The [author page](https://branchkit.dev/blog/author) has more.

## Add a picture

| Picture | Size | Use it for |
|---|---|---|
| [Share image](https://branchkit.dev/og.png) | 1200 × 630 | The cover of a post |
| [Terminal](https://branchkit.dev/screenshots/terminal.png) | 3200 × 1800 | A screenshot |
| [Icon](https://branchkit.dev/favicon.svg) | SVG, any size | A logo |
| [Icon as PNG](https://branchkit.dev/apple-touch-icon.png) | 180 × 180 | A logo, where an SVG isn’t accepted |

The terminal shows a real session that we made easier to read. Some lines are left out, the commands are on a lighter
band, and the last details of `branchkit ls` are in columns.

To change how it looks, edit [`draw-terminal.mjs`](marketing/draw-terminal.mjs) and run `node marketing/draw-terminal.mjs`. To
show a newer version, run `marketing/record-session.sh` before that.

## Answer the first questions

These come up under most posts. Use the answers as a start, and reply to what the person really asked.

**Why not a script?**

> A script can make the copy. Branchkit also points your env file to it, shows what changed, merges rows back and cleans up when
> the branch is gone. And you don’t have to stop your app to make a copy.

**Is my data safe?**

> It stays on your computer. Branchkit asks before it replaces or drops a database, unless you turned on automatic clean-up of
> deleted branches.

**Does it send anything home?**

> Nothing about you or your project. Once a day it looks for a new version, and [you can turn that
> off](https://branchkit.dev/docs/install#how-you-hear-about-a-new-version).

**Doesn’t that fill up my disk?**

> On Postgres 18 and later, with a disk that uses APFS, XFS or Btrfs, a copy takes no extra space at first. Elsewhere every
> branch has a full copy, so with a large database that adds up.

**Do I need an AI agent for it?**

> No. You and your agents use the same commands.

**What can’t it do?**

> It’s for local development, not for production. It doesn’t run on Windows, and merging is still experimental. The [known
> limits](https://branchkit.dev/docs/how-it-works#known-limits) have the rest.

## Facts, and where they come from

Check the page before you use a fact, because it changes along with Branchkit.

| Fact | Page |
|---|---|
| Works with Postgres 13 through 19, also in Docker, on macOS and Linux | [Install](docs/install.md) |
| Your app stays connected while a branch gets its copy | [Why there is a snapshot](docs/how-it-works.md#why-there-is-a-snapshot) |
| Nothing runs in the background | [How Branchkit works](docs/how-it-works.md) |
| Works with any migration tool, and does more with Prisma and Drizzle | [Prisma and Drizzle](docs/prisma-and-drizzle.md) |
| Has a skill for Claude Code, Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot | [AI agents](docs/ai-agents.md) |
| Free, without an account, under Apache 2.0 | [README](README.md) and [License](docs/license.md) |
