# Switch databases when you switch branches

A branch can have its own database, also when you use one folder and no git worktrees. Your env file then follows when you
switch branches, so your app finds the right data after a restart.

## Give a branch its own database

Make a branch, and then its database:

```bash
git checkout -b add-sale
branchkit new
```

The first time, `new` also asks whether to add a git hook. That hook is what makes your env file follow:

```text
created shop_dev_add_sale
  a copy of shop_dev as of just now
  DATABASE_URL written to ~/code/shop/.env
  Restart your app, or start it with: branchkit run <command>
When you switch branches, this folder keeps using shop_dev_add_sale, also on the main branch.
Add a git hook that switches the database along? [Y/n]
```

Say yes. You need the hook once per clone, and you can also add it later with `branchkit hook install`. If your coding agent
makes the database, it asks you about the hook first, because that changes your clone.

Now start your app with `branchkit run`:

```bash
branchkit run -- npm run dev
```

## Switch to another branch

Go to your main branch as you always do:

```bash
git checkout main
```

```text
Switched to branch 'main'
.env: DATABASE_URL → shop_dev
branchkit: main uses shop_dev. Restart your app, unless you started it with `branchkit run`: that does it for you
```

![The folder ~/code/shop is on the branch add-sale, and its env file leads to the add-sale database, shop_dev_add_sale. After git checkout main, the env file of the same folder leads to the main database, shop_dev.](images/switch-branches.svg "It is one folder. When you check out another branch, the env file leads to the database of that branch.")

Your env file now leads to your dev database, the one your main branch always uses. The app has to start again, because many
apps read the env file again but keep their connections to the old database. `branchkit run` does that for you:

```text
npm runs on shop_dev_add_sale (DATABASE_URL, PGDATABASE)
Shop is running
branchkit: main uses another database, so npm is started again
Shop is running
```

When you go back to `add-sale`, your env file leads to `shop_dev_add_sale` again, with everything you changed there.

## Your app still shows the data of the other branch

First start your app again, because it can still be connected to the database of the branch before. An app that you start
with `branchkit run` does that by itself.

If that doesn't help, ask which database it uses:

```bash
branchkit check
```

If the env file still leads to the other database, the git hook is not there, or it didn't run. Run `branchkit new` on a
branch with its own database, or `branchkit use-base` on your main branch, and start your app again. To have the env file
follow from now on, run `branchkit hook install`.

## Branches that don't need a database

A switch never makes a database. You do that yourself with `branchkit new`, for the branches where you want one. All other
branches in this folder use your dev database.

If you only forgot to make one, `branchkit run` tells you. It warns when it starts a command on such a branch, and calls your dev
database the base:

```text
warning: fix-tax has no database of its own, so it works on the base database shop_dev. `branchkit new` gives it one, `branchkit use-base` keeps it on the base without this warning
```

The command still runs, on your dev database. If that is what you want for this branch, run `branchkit use-base` on it once, and
`run` doesn't warn there again.

To put a branch back on your dev database, run `branchkit rm` on it. That drops the database of the branch.

## Work on two branches at once

One folder uses one database at a time. To work on two branches at once, or to let an agent work beside you, use git
worktrees:

```bash
git worktree add -b fix-tax ../shop-fix-tax
cd ../shop-fix-tax
branchkit new
```

A coding agent can make the worktree for you, and asks you before it runs `branchkit new` there. [Run several agents at
once](ai-agents.md#run-several-agents-at-once) shows how.

Every worktree has its own env file, so there is nothing to switch and no hook to install. The article [a separate Postgres
database for every git worktree](https://branchkit.dev/blog/postgres-database-per-git-worktree) explains this way of working,
also without Branchkit.

### When a worktree has no database yet

You decide whether a worktree gets its own database. Often you only find out halfway that a branch needs one, so
`branchkit new` works at any moment, and nothing makes one in advance. Until you choose, `branchkit run` asks:

```text
Which database should this worktree use?
It has none of its own yet.

  Its own database     a copy for this worktree only
  The shared shop_dev  from now on
❯ Not now              shared this once, ask again next time
```

If you already know that the worktree can stay on your dev database, say so in advance:

```bash
branchkit use-base
```

Then nothing asks again. If you want a database of its own later, run `branchkit new` there.

Where nobody can answer, `run`, `env` and `check` stop with exit code 2, and say which question to ask. That is what [a
coding agent](ai-agents.md) sees.

## Details

### Your main branch

Your main branch always uses your dev database, so `new` and `reset` refuse there.

### When you switch branches inside a worktree

The env file of the worktree then still leads to the database of the branch before. `status`, `check` and `run` say so:

```text
you're on fix-tax, but DATABASE_URL in .env leads to shop_dev_add_sale, the database of add-sale
```

`branchkit run` starts your app on the right database anyway, but an app that you start without it uses the other one. Run
`branchkit new` to point the worktree to the database of the branch it is on now. It makes that database when there is none.

### When you rename or delete a branch

The branch keeps its database when you rename it with `git branch -m`, and when you check it out in a worktree. A copy that
you make with `git branch -c` doesn't get it. After you delete the branch, `branchkit prune` [drops its
database](clean-up.md).

### What the git hook does

The hook runs after `git checkout` and `git switch`, and only changes the name of the database in the settings that you have.
It works while Postgres is down, and it never makes a switch fail. On a detached HEAD it leaves the env file as it is, and
`run` uses your dev database.

`branchkit hook remove` takes it out again. Without the hook, `run` still starts your app on the right database, and `check`
and `status` name the settings that lead to another one. To set those right, run `branchkit new`, or `branchkit use-base` on
your main branch.

### Where the git hook goes

With git 2.54 or newer it goes into the git config of your clone, and runs beside other hooks, such as Husky's.

An older git has one file for this hook. `hook install` makes that file when there is none, and otherwise prints the line to
add to yours. That line does nothing for a colleague who doesn't have Branchkit.

The hook remembers where Branchkit is, so it also works in git apps that don't have your shell's `PATH`. For [the version for
Node](install.md#alpine-linux-and-the-version-for-node) it remembers the Node it was installed with. If you removed that one,
run `branchkit hook install` again.
