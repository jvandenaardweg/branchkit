# Get started with Branchkit

Branchkit gives every git branch its own copy of your local Postgres database. A migration on one branch then no
longer breaks the others, and you and your agents can work on several branches at the same time.

## Install it

```bash
curl -fsSL https://branchkit.dev/install.sh | sh
```

## Set up your project

Run this once in your project. It finds your dev database, the one your main branch uses, and makes the copy that your
branches start from:

```bash
branchkit init
```

## Give a branch its own database

```bash
git checkout -b add-sale
branchkit new
branchkit run -- npm run dev
```

`branchkit new` copies your dev database and points your env file to the copy. `branchkit run` starts your
app on it. With git worktrees, run `branchkit new` in the worktree instead.

## Read on

- [Everyday commands](commands.md): switch branches, undo a bad migration, compare a branch and clean up.
- [AI agents](ai-agents.md): what your agent does by itself, and when it asks you.
- [Merge data](merge.md): bring the rows of a branch into your dev database.
- [Every command and setting](../apps/cli/README.md), on GitHub.
