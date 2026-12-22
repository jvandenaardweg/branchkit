# Changelog

## [0.1.1](https://github.com/jvandenaardweg/branchkit/compare/v0.1.0...v0.1.1) (2026-12-22)


### Bug Fixes

* **cli:** make the install script shorter and list what it changes ([#14](https://github.com/jvandenaardweg/branchkit/issues/14)) ([5958d1e](https://github.com/jvandenaardweg/branchkit/commit/5958d1e5043253c7f75e09e52d69d7d78cb9076c))

## 0.1.0 (2026-12-22)

The first public release of the Branchkit CLI: git-style database branching for your local Postgres, made for working with AI agents.

### Branches

- `branchkit new` gives a git worktree its own copy of your development database, data included, and writes the connection string into its env file.
- `branchkit new --from <branch>` starts from another branch's database instead.
- `branchkit use-base` keeps a worktree on the shared database.
- `branchkit rm` drops a branch's database when you are done.

### Save points

- `branchkit checkpoint` saves a database before a risky change and restores it afterwards.
- `branchkit reset` replaces a branch's database with a fresh copy.

### Overview

- `branchkit` shows every database, where it came from, and how its Prisma or Drizzle migrations compare with your main branch. Prisma 8 is included.
- `branchkit check` asks Postgres which database your running app uses.

### AI agents

- An agent skill for Claude Code, Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot makes the agent ask "a branched database, or the shared one?" before it changes data.
- `branchkit run` starts a command on the right database. It refuses to run for an agent until that question has an answer.
- Commands give their results as JSON with `--json`.

### Requirements

macOS or Linux, Node 22 or newer, PostgreSQL 13 or newer, and the `pg_dump` and `pg_restore` of your server's version. `branchkit update` installs new versions.
