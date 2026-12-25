# Branchkit with AI agents

The install script adds a skill for Claude Code, Codex, OpenCode, Grok Build, Antigravity and GitHub
Copilot. A skill is a file with instructions that the agent reads when it needs them.

With it, your agent:

- asks you once before it changes the database: a branched database, or the shared one? The shared
  one is your dev database. It recommends one of the two, and tells you when another worktree uses the
  shared one too.
- takes a branched one when nobody can answer, for example while you're away, and tells you.
- saves a checkpoint before a risky change, and goes back to it when the change goes wrong.
- never merges a branch's data into your dev database unless you ask for it.

You can [read the skill](../apps/cli/skill/SKILL.md), or print it with `branchkit skill`.

## Help your agent remember

An agent decides by itself when to read a skill, so it can miss the question. `branchkit init` offers
two things that help:

- a short note about the database in your project's `AGENTS.md` or `CLAUDE.md`, which agents read in
  every session
- permission for Claude Code to run a few safe commands, such as `new`, `status` and `diff`, without
  asking you each time

## Share the skill with your team

You can add only the skill, for example to a repo that you share:

```bash
npx skills add jvandenaardweg/branchkit
```

The skill runs the `branchkit` command, so everyone who uses it needs
[that installed](../README.md#install) too.

## If your agent can't reach Postgres

Some agents run commands in a sandbox without network access, and then they can't reach your local
Postgres either. The [reference](../apps/cli/README.md#agent-skill) shows how to allow it.
