<div align="center">

<a href="https://branchkit.dev"><img src="apps/www/public/og.png" alt="Git branches your code. Branchkit branches your database." width="800"></a>

# Branchkit

Free, open source database branching for your local Postgres.

[![Latest release](https://img.shields.io/github/v/release/jvandenaardweg/branchkit)](https://github.com/jvandenaardweg/branchkit/releases/latest)
[![License](https://img.shields.io/github/license/jvandenaardweg/branchkit)](LICENSE)

[Website](https://branchkit.dev) • [Documentation](#documentation) • [Report an issue](https://github.com/jvandenaardweg/branchkit/issues)

</div>

All your git branches share one local database. Rename a column on one branch, and the code on
the others stops working.

With Branchkit, a branch can have its own copy of your dev database, data included. Change
whatever you like in it, and your other branches keep working. That helps when you switch between
two features, and even more when a few AI agents work at the same time.

It uses the Postgres you already run, also in Docker, and works with any ORM. There is no account,
and your data stays on your machine. It's for local development, not for production.

## Install

```bash
curl -fsSL https://branchkit.dev/install.sh | sh
```

You need macOS or Linux, git and a local Postgres. The script installs into your home folder,
without sudo. You can [read it first](apps/cli/install.sh), and
[uninstall](apps/cli/README.md#uninstall) later.

## Get started

Run this once in your project. It finds your dev database, the one your main branch uses, and gets
a copy ready for your branches to start from:

```bash
branchkit init
```

Then give a branch its own database, and start your app on it:

```bash
git checkout -b add-sale
branchkit new
branchkit run -- npm run dev
```

Say yes when it offers a git hook: then your env file follows when you switch branches. Switch while
your app runs, and Branchkit restarts it on the right database. With git worktrees, run
`branchkit new` in the worktree instead.

When you're done with the branch, `branchkit rm` drops its database. You can
[merge your changes back](docs/commands.md#bring-the-data-back) first.

## Use it with AI agents

The install script also adds a skill for Claude Code, Codex, OpenCode, Grok Build, Antigravity and
GitHub Copilot. Your agent then asks before it changes your database: a branched database, or the
shared one? If you're not there to answer, it takes a branched one and tells you.

Your agent can do the whole setup too. Paste this:

```text
Install the branchkit CLI with
`curl -fsSL https://branchkit.dev/install.sh | sh`,
then run `branchkit skill` and follow it whenever work touches the database.
If this project uses Postgres, offer to give this branch its own copy now.
```

## Documentation

- [Everyday commands](docs/commands.md): undo a bad migration, compare a branch, clean up
- [Merge the data of a branch](docs/merge.md): bring the data of several branches together
- [AI agents](docs/ai-agents.md): what the skill does, and how to share it with your team
- [Working without worktrees](apps/cli/README.md#branches-without-worktrees): switching branches in one folder
- [Full reference](apps/cli/README.md): every command and setting, how it works and the known limits

## Contributing

Something broken or missing? [Open an issue](https://github.com/jvandenaardweg/branchkit/issues),
or run `branchkit feedback` to start one from your terminal. To work on the code, read
[CONTRIBUTING.md](CONTRIBUTING.md). Please report security problems [in private](SECURITY.md).

## License

[Apache-2.0](LICENSE). The name and logo are [not included](docs/license.md).
