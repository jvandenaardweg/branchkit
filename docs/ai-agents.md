# Use Branchkit with AI agents

With Branchkit, every coding agent can work on its own copy of your dev database. One agent can rename a column while another
one goes on with the old name, and your own data stays as it is.

Agents learn this from a skill, a file with instructions that they read when they need them. It works with Claude Code,
Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot.

## Set it up

The [install script](install.md) adds the skill, so you normally have it already. If you don't, let your agent do it. Paste
this into it:

```text
Install the branchkit CLI with
`curl -fsSL https://branchkit.dev/install.sh | sh`,
then run `branchkit skill` and follow it whenever work touches the database.
If this project uses Postgres, offer to give this branch its own copy now.
```

### Help your agent remember

An agent decides by itself when to read a skill, so it can miss the moment. Run this in your project, and say yes when it
asks whether you use a coding agent:

```bash
branchkit init
```

That adds two things. The first is a short note about the database in your project's `AGENTS.md` or `CLAUDE.md`, which agents
read in every session. Commit it, and your team has it too. The second lets Claude Code run [a few safe
commands](#what-claude-code-may-run-without-asking) without asking you each time.

## Run several agents at once

Give each agent a worktree of its own:

```bash
git worktree add -b add-sale ../shop-add-sale
git worktree add -b fix-tax ../shop-fix-tax
```

Start an agent in each folder. When its work touches the database, it runs `branchkit new` there after your yes, so each one
gets its own copy. Meanwhile you can see what they do:

- `branchkit ls` shows [what each one is about](find-branches.md#what-a-branch-is-about).
- `branchkit diff add-sale` shows [what one of them changed](compare-databases.md).

## When it asks you

- Before it changes the database for the first time, it asks which one to use: "a branched database, or the shared one?" A
  branched database is a copy for this branch only. The shared one is your dev database.
- Before a merge, a promote or a drop, it shows you what that would do.
- It never merges a branch's data into your dev database unless you ask for it.

If an agent skips the first question, `branchkit run` stops it. In a worktree where nobody chose yet, it exits with 2 and
tells the agent what to ask you.

You can [read the skill](../apps/cli/skills/branchkit/SKILL.md) yourself, or print it with `branchkit skill`.

## What your agent does by itself

Once the branch has its own database, your agent starts your app, your migrations and your tests on that one. Before a risky
change it saves a [checkpoint](checkpoints.md), and it goes back to that when the change goes wrong.

When nobody can answer, for example in a scheduled run, it takes a database of its own and tells you.

## If your agent can't reach Postgres

Some agents run commands in a sandbox without network access, and then they can't reach your local Postgres either. Branchkit
says so when that is why it can't connect. Let the agent run it outside its sandbox, or let the sandbox connect. In Codex
that is a setting in `~/.codex/config.toml`:

```toml
[sandbox_workspace_write]
network_access = true
```

## Install the skill yourself

If you installed Branchkit without the skill, or removed it, this puts it back:

```bash
branchkit skill install
```

The skill is part of Branchkit, so it always fits the version that you have, and `branchkit update` updates it too.

### Share the skill with your team

You can also add only the skill, for example to a repo that you share:

```bash
npx skills add jvandenaardweg/branchkit
```

The skill runs the `branchkit` command, so everyone who uses it has to [install that](install.md) too. This gets the newest
skill from GitHub, which can name commands that your version doesn't have yet. Update it with `npx skills update branchkit`,
as `branchkit update` may leave it as it is.

## Details

### What Claude Code may run without asking

`branchkit init` adds rules to `~/.claude/settings.json` for commands that can't lose anything: `new`, `use-base`, `env`,
`status`, `check`, `diff`, `ls`, `tree`, `checkpoint ls`, `changelog` and `update --check`, bare or with `--json`.

Claude Code still asks for everything that drops or replaces data, and for `run`, which can start any command. It also asks
for other options, because `--url` or `--worktree` would point a command somewhere else. There is one exception. If you
turned on [`auto-prune`](clean-up.md#let-new-clean-up-by-itself), `new` also drops databases of deleted branches, and Claude
Code doesn't ask before that.

### Where the skill goes

`branchkit skill install` writes it to `~/.claude/skills/branchkit/`. It links that folder into `~/.agents/skills/`, which
Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot read. When Codex or OpenCode is installed, it also links it into
their own folders.

### Where the note goes

`branchkit init` adds the note to the `AGENTS.md` or `CLAUDE.md` that is there. A project with neither gets an `AGENTS.md`,
and a `CLAUDE.md` that imports it.

### In a script

An agent or script that reads the output of a command can use [`--json`](json-output.md).
