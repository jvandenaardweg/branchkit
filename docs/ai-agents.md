# Use Branchkit with AI agents

With Branchkit, every coding agent can work on its own copy of your dev database. One agent can rename a column while another one goes on with the old name, and your own data stays as it is.

The [install script](install.md) adds a skill for Claude Code, Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot. A skill is a file with instructions that the agent reads when it needs them.

## What your agent does by itself

- It asks you once before it changes the database: a branched database, or the shared one? The shared one is your dev database.
- It takes a branched one when nobody can answer, for example in a scheduled run, and tells you.
- It starts your app, your migrations and your tests on that database.
- It saves a [checkpoint](checkpoints.md) before a risky change, and goes back to it when the change goes wrong.
- It shows you what a merge, a promote or a drop would do before it does that.
- It never merges a branch's data into your dev database unless you ask for it.

You can [read the skill](../apps/cli/skills/branchkit/SKILL.md), or print it with `branchkit skill`.

## Let your agent set it up

Paste this into your agent:

```text
Install the branchkit CLI with
`curl -fsSL https://branchkit.dev/install.sh | sh`,
then run `branchkit skill` and follow it whenever work touches the database.
If this project uses Postgres, offer to give this branch its own copy now.
```

## Run several agents at once

Give each agent a worktree of its own:

```bash
git worktree add -b add-sale ../shop-add-sale
git worktree add -b fix-tax ../shop-fix-tax
```

Start an agent in each folder. When its work touches the database, it runs `branchkit new` there after your yes. `branchkit ls` shows you [what each one is about](find-branches.md#what-a-branch-is-about), and
`branchkit diff add-sale` shows [what it changed](compare-databases.md).

## Help your agent remember

An agent decides by itself when to read a skill, so it can miss the question. `branchkit init` asks once whether you use a coding agent. A yes installs the skill and adds two things that help:

- A short note about the database in your project's `AGENTS.md` or `CLAUDE.md`, which agents read in every session. Commit it, and your team has it too. A project with neither gets an `AGENTS.md`, and a
  `CLAUDE.md` that imports it.
- Permission for Claude Code to run a few safe commands without asking you each time, by rules in `~/.claude/settings.json`: `new`, `use-base`, `env`, `status`, `check`, `diff`, `ls`, `tree`,
  `checkpoint ls`, `changelog` and `update --check`, bare or with `--json`.

Claude Code still asks for everything that drops or replaces data, for `run`, which can start any command, and for other options, as `--url` or `--worktree` would point a command somewhere else. The one exception
is `new` once you turned on that it [drops left-over databases](clean-up.md#let-new-clean-up-by-itself).

If an agent does skip the question, `branchkit run` stops it. In a worktree where nobody chose yet, it exits with 2 and tells the agent what to ask you.

## Install or update the skill

```bash
branchkit skill install
```

This writes the skill to `~/.claude/skills/branchkit/`, and links that folder into `~/.agents/skills/`, which Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot read. When Codex or OpenCode is installed, it also
links it into their own folders. The skill is part of the program, so it always fits the version that you have, and `branchkit update` updates it too.

### Share the skill with your team

You can add only the skill, for example to a repo that you share:

```bash
npx skills add jvandenaardweg/branchkit
```

The skill runs the `branchkit` command, so everyone who uses it has to [install that](install.md) too. This gets the newest skill from GitHub, which can name commands that your version doesn't have yet. Update
that one with `npx skills update branchkit`, as `branchkit update` may leave it as it is.

## If your agent can't reach Postgres

Some agents run commands in a sandbox without network access, and then they can't reach your local Postgres either. Branchkit says so when that is why it can't connect. Let the agent run it outside its sandbox, or
let the sandbox connect. In Codex that is a setting in `~/.codex/config.toml`:

```toml
[sandbox_workspace_write]
network_access = true
```

An agent or script that reads the output of a command can use [`--json`](json-output.md).
