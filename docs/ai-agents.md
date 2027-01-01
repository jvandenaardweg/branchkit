# Use Branchkit with AI agents

Several agents can work on one project at once, each on its own branch. They still share your dev database, the one your main
branch uses. When the agent on `fix-tax` renames the column `price` to `net_price`, the code on `add-sale` still asks for
`price`, and breaks. The agent there then looks for a bug that isn't in its code.

With Branchkit, every agent works on its own copy. The rename reaches nobody else until you merge it, and your own data stays
as it is.

## Set it up

The [install script](install.md) adds a skill, a file with instructions that agents read when they need them. It works with
Claude Code, Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot. If you don't have Branchkit yet, paste this into
your agent, and it does the rest:

```markdown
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
read in every session. It tells them to ask you first, and to run `branchkit skill`, which prints the skill. So it also works
for an agent that doesn't have it. Commit the note, and your team has it too. The second lets Claude Code run [a few safe
commands](#what-claude-code-may-run-without-asking) without asking you each time.

## What a session looks like

This is a real session with Claude Code in a worktree for `fix-tax`, shortened. You ask for a change as you always do:

> Rename the column price of products to net_price, because our prices are without tax.

The agent sees that this needs a migration and that nobody chose a database yet. So it asks, before it changes a file:

> Renaming products.price to net_price needs a migration on your local Postgres. Should it run on a branched database, which
> only this branch (fix-tax) uses, or on the shared shop_dev, which every checkout uses?

You choose the branched one. It then changes the code, and runs these commands along the way:

```bash
branchkit new
branchkit describe "rename products.price to net_price"
branchkit run -- npm run db:migrate
branchkit diff
branchkit run -- npm run dev
branchkit status --wait 30
```

It makes the copy and says what the branch is about. Then it runs the migration on the copy, looks at what changed, starts the
app and checks that the app really uses the copy. At the end it reports:

> `products.price` is now `net_price`, in the code and in this branch's own database, `shop_dev_fix_tax`. I didn't change the
> shared `shop_dev`, and nothing is committed yet.

## What you can ask your agent

You don't have to know the commands. Say what you want:

| You say | Your agent does this |
|---|---|
| "Undo that migration" | It goes back to the [checkpoint](checkpoints.md) that it saved before a risky change. |
| "What did you change in the data?" | It [compares the branch](compare-databases.md) with your dev database, with `branchkit diff`. |
| "Start from the data of `add-sale`" | It [copies that database](checkpoints.md#start-from-another-branch) instead of your dev database, with `branchkit new --from add-sale`. |
| "Bring these rows to my dev database" | It shows what a [merge](merge.md) would write, and merges after your yes. |
| "Clean up after the branches I deleted" | It shows [which databases would go](clean-up.md), and drops the ones you agree to. |
| "Which branch was about the sale price?" | It [looks for that word](find-branches.md#find-a-branch-again), with `branchkit ls sale`. |

## Run several agents at once

Each agent works in a git worktree of its own, and Claude Code makes that for you. In the folder you cloned, start the first
agent:

```bash
claude --worktree add-sale
```

Start the second one in another terminal, in the same folder:

```bash
claude --worktree fix-tax
```

In the Codex app, choose **Worktree** when you start a chat.

Git leaves `.env` out of a new worktree, and `branchkit new` only adds the address of the database, not your other settings.
The article [how to set up a git worktree](https://branchkit.dev/blog/set-up-git-worktree) has a setup script that copies the
file, and shows how to let your agents run it by themselves.

When the work of an agent touches the database, it runs `branchkit new` in its worktree after your yes, so each one gets its
own copy.

Claude Code calls the branch `worktree-add-sale`, so use that name in every command, also in `merge` and `rm`. The Codex app
makes a worktree without a branch. For that one, use the name of its database, which `branchkit ls` shows.

In a terminal of your own, in the folder you cloned, you can see what they do:

- `branchkit ls` shows [what each one is about](find-branches.md#what-a-branch-is-about).
- `branchkit diff worktree-add-sale` shows [what one of them changed](compare-databases.md).

## When it asks you

- Before it changes the database for the first time, it asks which one to use: "a branched database, or the shared one?" A
  branched database is a copy for this branch only. The shared one is your dev database.
- Before a merge, a promote or a drop, it shows you what that would do.
- It never merges a branch's data into your dev database unless you ask for it.

If an agent skips the first question, `branchkit run` stops it. In a worktree where nobody chose yet, it exits with 2 and
tells the agent what to ask you. In the folder you cloned it [only warns](switch-branches.md#branches-that-dont-need-a-database),
and the command runs on your dev database.

You can [read the skill](../apps/cli/skills/branchkit/SKILL.md) yourself, or print it with `branchkit skill`.

## What your agent does by itself

Once the branch has its own database, your agent starts your app, your migrations and your tests on that one. Before a change
that is hard to undo it saves a [checkpoint](checkpoints.md), so it can go back when that goes wrong.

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
`status`, `check`, `diff`, `ls`, `tree`, `skill`, `checkpoint ls`, `changelog` and `update --check`, bare or with `--json`.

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
