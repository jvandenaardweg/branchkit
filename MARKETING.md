# Texts to promote Branchkit

Use these when you post about Branchkit somewhere else, such as a news post, a mail or an entry in a list. Shorten them where
you have to, but keep the words for what Branchkit is. The words we use for the databases, and how we write, are in
[`.claude/rules/writing.md`](.claude/rules/writing.md).

- In a first announcement, Branchkit is "a new, free and open source command-line tool".
- Leave out the version and the commands. They change, and the docs have them.
- Write "PostgreSQL" where the readers do, such as on postgresql.org, and "Postgres" elsewhere.
- Link the name Branchkit to the homepage. Google sees a link on a search term, such as "database branching", as spam.
- Check the facts against [`docs/how-it-works.md`](docs/how-it-works.md) before you post, such as the versions of Postgres.
- Don't name other tools that do something similar.

## Short description

> Branchkit is a free, open source command-line tool that brings database branching to your local Postgres. Every git branch
> or worktree can have its own copy of your database, data included, which you and your AI agents can change, diff and merge
> back without breaking each other’s work.

Where only one sentence fits, use the first.

## Title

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
