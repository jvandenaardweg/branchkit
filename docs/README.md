# Get started with Branchkit

The branches of a project normally share one dev database. When a coding agent renames a column on one branch, the code on the
other branches breaks, also that of the agents that work there. Branchkit gives each branch its own copy of your dev
database, the one your main branch uses. It uses the Postgres you already run on your computer, also in Docker.

## Let your coding agent set it up

Open your coding agent in your project, and paste this:

```markdown
Install the branchkit CLI with
`curl -fsSL https://branchkit.dev/install.sh | sh`,
then run `branchkit skill` and follow it whenever work touches the database.
If this project uses Postgres, offer to give this branch its own copy now.
```

It installs Branchkit, reads how to use it, and offers to give the branch you're on its own copy. From then on, it asks you
"a branched database, or the shared one?" before its work changes the database. The shared one is your dev database.

To [help it remember](ai-agents.md#help-your-agent-remember), run `branchkit init` once yourself, and say yes when it asks
whether you use a coding agent.

If you'd rather do it yourself, the next three steps are all you need.

## Install Branchkit

```bash
curl -fsSL https://branchkit.dev/install.sh | sh
```

You need macOS or Linux, git and a local Postgres 13 or newer. The script also adds a skill, which teaches your coding
agent to use Branchkit. [Install and update](install.md) says what else the script does.

## Set up your project

Run this once in your project:

```bash
branchkit init
```

It finds your dev database, shows what it found, and saves that when you press Enter. Then it asks whether you use a coding
agent, and makes the copy that your branches start from. If it finds the wrong thing, or for a whole team, see [Settings](settings.md).

## Give a branch its own database

Make a branch, and then its database:

```bash
git checkout -b add-sale
branchkit new
```

```text
created shop_dev_add_sale
  a copy of shop_dev as of just now
  DATABASE_URL written to ~/code/shop/.env
  Restart your app, or start it with: branchkit run <command>
```

The first time, `new` also offers to add a git hook. Say yes, because your env file then follows when you [switch
branches](switch-branches.md).

Your env file now leads to the copy, so start your app again:

```bash
branchkit run -- npm run dev
```

## Work with AI agents

Ask your agent for a change as you always do. When it needs the database, it asks which one to use. Say "branched", and it
runs `branchkit new` and works on that copy. Before you keep the result, look at what it did:

```bash
branchkit ls
branchkit diff add-sale
```

`ls` shows every branch with its database and what it is about. `diff` shows the tables and rows that the branch changed.

One folder uses one database at a time. So when several agents work at once, each one needs a git worktree of its own. Claude
Code makes one when you start it like this:

```bash
claude --worktree fix-tax
```

Its branch is then called `worktree-fix-tax`. In the Codex app, choose **Worktree** when you start a chat. [Use Branchkit with
AI agents](ai-agents.md) shows a whole session, and what else you can ask.

For a worktree that you work in yourself, [make it with git](switch-branches.md#work-on-two-branches-at-once), and run
`branchkit new` there.

## See which database you use

```bash
branchkit status
```

```text
This branch has its own database: shop_dev_add_sale

  Branch       add-sale
  Copied from  shop_dev, just now
  Migrations   ✓ same migrations
  App          none connected
```

To [see all of them](find-branches.md), run `branchkit ls`. To see which database your running app really uses, run
`branchkit check`.

In some output you see `base`. That is your dev database, the one that every copy starts from.

## Go back, keep or drop

What you do next depends on how the work went:

| You want to | Do this |
|---|---|
| Start again | `branchkit reset` gives the branch a fresh copy of your dev database. |
| Go back to a moment you chose | Save a [checkpoint](checkpoints.md) before a risky change, and restore it. |
| Get what is new in your dev database | `branchkit sync` [brings it into the branch](merge.md#bring-your-dev-databases-changes-into-a-branch), and keeps the branch's own changes. |
| Know what the branch did | [Compare it](compare-databases.md) with your dev database. |
| Keep its data | [Merge it](merge.md) into your dev database, or [replace all of that](promote.md) with the branch's. |
| Drop its database | `branchkit rm` does that, and the branch itself stays. |
| Clean up after deleted branches | `branchkit prune` [drops the databases](clean-up.md) they left behind. |

## What it doesn't do

Branchkit is for local development on macOS and Linux, not for production. Your data stays on your computer, and there is no
account. It copies databases, but it never writes a migration or runs one for you. [How it works](how-it-works.md) has the
other limits.

## Read on

- [Point your app to the right database](env-files.md): how your app finds the database of its branch.
- [Prisma and Drizzle](prisma-and-drizzle.md): run a migration on a branch, undo it, and bring it to your main branch.
- [Every command](commands.md) with its options, and [the JSON output](json-output.md) for scripts.
