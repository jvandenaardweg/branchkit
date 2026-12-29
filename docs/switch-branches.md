# Switch databases when you switch branches

A branch can have its own database, also when you use one folder and no git worktrees. Your env file then
follows when you switch branches.

## Give a branch its own database

```bash
git checkout -b add-sale
branchkit new
```

The first time, `new` asks whether to add a git hook:

```text
created shop_dev_add_sale
  a copy of shop_dev as of just now
  DATABASE_URL written to ~/code/shop/.env
  Restart your app, or start it with: branchkit run <command>
When you switch branches, this folder keeps using shop_dev_add_sale, also on the main branch.
Add a git hook that switches the database along? [Y/n]
```

Say yes, or add the hook later. You need it once per clone:

```bash
branchkit hook install
```

## Switch to another branch

```bash
git checkout main
```

```text
Switched to branch 'main'
.env: DATABASE_URL → shop_dev
branchkit: main uses shop_dev. Restart your app, unless you started it with `branchkit run`: that does it for you
```

Your main branch always uses your dev database, so `new` and `reset` refuse there. Go back to `add-sale`, and your env file leads to `shop_dev_add_sale` again.

**Your app has to start again after a switch.** Many apps read the env file again but keep their connections to the old database.
`branchkit run` starts your app again for you:

```bash
branchkit run -- npm run dev
```

```text
npm runs on shop_dev_add_sale (DATABASE_URL, PGDATABASE)
Shop is running
branchkit: main uses another database, so npm is started again
Shop is running
```

## Branches that don't need one

A switch never makes a database. You do that with `branchkit new`, for the branches where you want one. In the folder you cloned, all other branches
use your dev database.

To put a branch back on your dev database, run `branchkit rm` on it. That drops the database of the branch.

## Work on two branches at once

One folder uses one database at a time. To work on two branches at once, or to let an agent work beside you, use git worktrees:

```bash
git worktree add -b fix-tax ../shop-fix-tax
cd ../shop-fix-tax
branchkit new
```

Every worktree has its own env file, so there is nothing to switch and no hook to install. How this works, and what to do without Branchkit, is
in [a separate Postgres database for every git worktree](https://branchkit.dev/blog/postgres-database-per-git-worktree).

### When a worktree has no database yet

You decide whether a worktree gets its own database. Often you only find out halfway that a branch needs one, so `branchkit new` works at any
moment, and nothing makes one in advance. Until you choose, `branchkit run` asks:

```text
Which database should this worktree use?
It has none of its own yet.

  Its own database     a copy for this worktree only
  The shared shop_dev  from now on
❯ Not now              shared this once, ask again next time
```

You can also answer in advance, to stay on your dev database:

```bash
branchkit use-base
```

Nothing asks again after that. Your choice goes when you remove the worktree, and `branchkit new` replaces it. After `branchkit rm` the question is
open again. Where nobody can answer, `run`, `env` and `check` stop with exit code 2, and say which question to ask. That is what
[a coding agent](ai-agents.md) sees.

### When you switch branches inside a worktree

The env file of the worktree then still leads to the database of the branch before. `status`, `check` and `run` say so:

```text
you're on fix-tax, but DATABASE_URL in .env leads to shop_dev_add_sale, the database of add-sale
```

`branchkit run` starts your app on the right database anyway. An app that you start without it uses the other one. Run `branchkit new` to point the
worktree to the database of the branch it is on now. It makes that when there is none.

## About the git hook

- It runs after `git checkout` and `git switch`. It only changes the name of the database in the settings that you have. It works while Postgres is
  down, and never makes a switch fail.
- With git 2.54 or newer it goes into the git config of your clone, and runs beside other hooks, such as Husky's.
- An older git has one file for this hook. `hook install` makes that file when there is none, and otherwise prints the line to add to yours. That line
  does nothing for a colleague who doesn't have Branchkit.
- The line that 0.4.0 and older printed gives those colleagues an error at every switch. Replace it with this one:

  ```bash
  (PATH="$PATH:$HOME/.local/bin"; [ "$3" = 0 ] || ! command -v branchkit >/dev/null || branchkit hook post-checkout "$@" || true)
  ```

- It also works in git apps that don't have your shell's `PATH`, because it remembers where Branchkit is. For
  [the version for Node](install.md#the-version-for-node) it remembers the Node it was installed with. When you removed that one, run `hook install` again.
- On a detached HEAD it leaves the env file as it is, and `run` uses your dev database.

`branchkit hook remove` takes it out again. Without the hook, `run` still starts your app on the right database, and `check` and `status` name the settings
that lead to another one. `new`, or `use-base` on your main branch, sets them right.

## When you rename or delete a branch

The database goes with the branch when you rename it with `git branch -m`, and when you check it out in a worktree. A copy that you make with
`git branch -c` does not get it. After you delete the branch, `branchkit prune` [drops its database](clean-up.md).
