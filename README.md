<div align="center">

<a href="https://branchkit.dev"><img src="apps/www/public/og.png" alt="Git branches your code. Branchkit branches your database." width="800"></a>

# Branchkit

[![Latest release](https://img.shields.io/github/v/release/jvandenaardweg/branchkit)](https://github.com/jvandenaardweg/branchkit/releases/latest)
[![License](https://img.shields.io/github/license/jvandenaardweg/branchkit)](LICENSE)

[Website](https://branchkit.dev) • [Documentation](apps/cli/README.md) • [Report an issue](https://github.com/jvandenaardweg/branchkit/issues)

</div>

Git worktrees keep your files apart, but they all use the same local Postgres. When one branch
or AI agent runs a migration, a seed or a reset, it happens to all of them. With Branchkit, any
worktree or branch can have its own copy of your development database, data included.

It runs on the Postgres you already have. There is no account, and your migrations stay with
Prisma, Drizzle or whatever you use.

## Install

```bash
curl -fsSL https://branchkit.dev/install.sh | sh
```

You need macOS or Linux, Node 22 or newer, and a local PostgreSQL 13 or newer with the
[`pg_dump` and `pg_restore` of its version](apps/cli/README.md#pg_dump-and-pg_restore).

Want to read it first? [The script](apps/cli/install.sh) starts with a short list of what it does.
It stays in your home folder, never uses sudo, and you can [undo it](apps/cli/README.md#uninstall).

## Get started

```bash
branchkit init                  # once per repo: find your dev database, make a copy to clone from
branchkit new                   # in a git worktree, or on a branch: give it its own database
branchkit run -- npm run dev    # start your app on it
```

No worktrees? Then [the database follows](apps/cli/README.md#branches-without-worktrees) when you switch branches in one folder.

Run `branchkit` to see every database, where it came from, and whether its Prisma or Drizzle
migrations match your main branch:

```text
● shop_development                   412 MB  base · main
└─ ◌ shop_snapshot                   412 MB  snapshot · refreshed 2h ago
   └─ ● shop_dev_feature_new_prices  428 MB  feature/new-prices  ✓ in sync         ← here
      ├─ ◆ before_seed               428 MB  checkpoint · 14m ago
      └─ ● shop_dev_hotfix           428 MB  hotfix              ▲ 1 not on main
```

A few more commands you will use:

| Command | What it does |
|---|---|
| `branchkit checkpoint save <name>` | Save the database before a risky change. |
| `branchkit checkpoint restore <name>` | Go back to that save point. |
| `branchkit new --from <branch>` | Start from another branch's database. |
| `branchkit status` | See which database this worktree uses, what it was copied from, its migrations and its checkpoints. |
| `branchkit check` | Ask Postgres which database your running app uses. |
| `branchkit diff` | See how the branch's database differs from your base: which tables, then one table, then one row. |
| `branchkit merge <branch>` | In your main checkout: bring what the branch changed into your base, and keep the rest. `branchkit merge main` in a worktree goes the other way. |
| `branchkit promote` | Make the branch's database your new base. The old one is kept as a backup. |
| `branchkit rm` | Drop the branch's database when you are done. |
| `branchkit hook install` | Without worktrees: have the env file follow when you switch branches. |

The [documentation](apps/cli/README.md) has every command, the setup options, how it works and
the known limits.

## Use it with your AI agent

The install script also adds a skill for Claude Code, Codex, OpenCode, Grok Build, Antigravity
and GitHub Copilot. With it, your agent asks you one question before it changes the database: a
branched database, or the shared one? When you are not there to answer, it takes a branched one and
tells you.

You can also install only the skill, for example to share it with your team in a repo. It runs the
`branchkit` command, so everyone who uses it needs that installed too:

```bash
npx skills add jvandenaardweg/branchkit
```

Or leave the whole setup to your agent. Paste this:

```text
Install the branchkit CLI with
`curl -fsSL https://branchkit.dev/install.sh | sh`,
then run `branchkit skill` and follow it whenever work touches the database.
If this project uses Postgres, offer to give this branch its own copy now.
```

## Desktop app (beta)

A desktop app for macOS and Linux is in beta and has no download yet. You don't need it to use
Branchkit. See [apps/desktop](apps/desktop/README.md).

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to build Branchkit from source. Please report
security problems [in private](SECURITY.md).

## License

Copyright © 2026 Jordy van den Aardweg. The source code is licensed under
[Apache-2.0](LICENSE): you may use, change and redistribute it, also commercially, as long as
you keep the license and copyright notices and say which files you changed. Versions 0.1.0 and
0.1.1 were released under AGPL-3.0-or-later.

The Branchkit name and logo are not covered by that license, so a fork needs a different name.
See [TRADEMARK.md](TRADEMARK.md).
