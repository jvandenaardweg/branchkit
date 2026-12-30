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

With Branchkit, a branch can have its own copy of your dev database, data included. Change what
you like in it, and your other branches keep working. That helps when you switch between two
features, and even more when AI agents work at the same time.

It uses the Postgres you already run, also in Docker, and works with any ORM, such as Prisma and
Drizzle. There is no account, and your data stays on your machine. It's for local development, not
production. See [when not to use it](https://branchkit.dev/docs/how-it-works#when-not-to-use-branchkit).

**Why a CLI?** AI agents already work in the terminal, just like you. So Branchkit is a command-line
tool: you and your agents use the same commands.

## Install

```bash
curl -fsSL https://branchkit.dev/install.sh | sh
```

You need macOS or Linux, git and a local Postgres. You can
[read the script first](apps/cli/install.sh), and [uninstall](https://branchkit.dev/docs/install#uninstall-branchkit) later.

## Get started

Run this once in your project. It finds your dev database, the one your main branch uses, and makes
the copy your branches start from:

```bash
branchkit init
```

Then give a branch its own database, and start your app on it:

```bash
git checkout -b add-sale
branchkit new
branchkit run -- npm run dev
```

Say yes to its git hook: then your env file follows when you switch branches. With git worktrees,
run `branchkit new` in the worktree instead.

When you're done with the branch, `branchkit rm` drops its database. You can
[merge your changes back](https://branchkit.dev/docs/merge) first.

## Use it with AI agents

The install script also adds a skill for Claude Code, Codex, OpenCode, Grok Build, Antigravity and
GitHub Copilot. Your agent then asks before it changes your database: a branched database, or the
shared one? When nobody can answer, it takes a branched one and tells you.

Your agent can do the setup too. Paste this:

```text
Install the branchkit CLI with
`curl -fsSL https://branchkit.dev/install.sh | sh`,
then run `branchkit skill` and follow it whenever work touches the database.
If this project uses Postgres, offer to give this branch its own copy now.
```

## Documentation

- [Get started](https://branchkit.dev/docs): the first commands, and where to read on
- [Switch branches](https://branchkit.dev/docs/switch-branches): work in one folder, without worktrees
- [Merge the data of a branch](https://branchkit.dev/docs/merge): bring the data of several branches together
- [AI agents](https://branchkit.dev/docs/ai-agents): what the skill does, and how to share it with your team
- [Every command](https://branchkit.dev/docs/commands): what each one does, with its options

## Contributing

Something broken or missing? [Open an issue](https://github.com/jvandenaardweg/branchkit/issues),
or run `branchkit feedback`. To work on the code, read [CONTRIBUTING.md](CONTRIBUTING.md). Please
report security problems [in private](SECURITY.md).

## License

[Apache-2.0](LICENSE). The name and logo are [not included](docs/license.md).
