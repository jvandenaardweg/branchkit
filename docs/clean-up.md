# Clean up left-over databases

When you delete a branch or a worktree, its database stays on your server. `branchkit prune` finds those databases and drops them after a yes.

## Drop what deleted branches left behind

Run this in any folder of the project:

```bash
branchkit prune
```

```text
1 database whose worktree or branch is gone:

  shop_dev_new_cart
    7.8 MB · created just now · branch new-cart still exists
    worktree was ~/code/shop-new-cart
    with its 1 checkpoint: before_seed

Left alone:
  shop_dev_fix_tax  1 open connection (psql)

This DROPS 1 database and 1 checkpoint. There is no backup of them. Continue? [y/N]
```

It asks once, for all of them. To look first, use `branchkit prune --dry-run`. To drop only some, name them: `branchkit prune shop_dev_new_cart`.

If you want to keep the data, [merge it](merge.md) before you drop the database.

## Drop the database of one branch

```bash
branchkit rm
```

This drops the database of the branch you're on, with its checkpoints. The branch itself stays. For another branch, name it: `branchkit rm add-sale`.

When a merge left rows of the branch behind, it warns you:

```text
warning: 1 row is only in shop_dev_fix_tax: the last merge into shop_dev left it behind
This DROPS database "shop_dev_fix_tax" and its checkpoints. Continue? [y/N]
```

## Keep a database whatever happens

```bash
branchkit protect
```

```text
protected shop_dev_add_sale: nothing drops or replaces it until `branchkit unprotect`
```

`rm`, `reset`, `prune`, `checkpoint restore` and a merge into it all refuse until you run `branchkit unprotect`. `branchkit ls` and `branchkit status` show a 🔒 after its name. For another branch, name it:
`branchkit protect add-sale`.

## Let `new` clean up by itself

```bash
branchkit config set auto-prune on
```

From then on, every `branchkit new` in this clone looks for databases that `prune` would list. When it first sees one, it says so:

```text
note: the worktree or branch of shop_dev_add_login is gone, so `branchkit new` drops it after 7 days.
To keep it: `branchkit protect shop_dev_add_login`
```

The first `new` after those 7 days drops it with its checkpoints, and says that it did. There is no backup. Nothing runs in the background, so without a `new` nothing is dropped.

- It is off until you turn it on. While it is off, `new` only says how many databases are left over.
- Check the branch out again within those days, and `new` gives you the same database. The days also start again for one that was in use.
- It leaves alone whatever `prune` leaves alone, and also a database with rows that the last merge left behind. Only `prune` drops that one.
- When you deleted the folder of a worktree by hand, it only names the database, until you run `git worktree prune`.

## What `prune` leaves alone

It only drops a database that was made for a worktree or branch of this clone, when git no longer has that. It says why it leaves one alone:

- It is protected, or something is connected to it. `prune` never disconnects anybody.
- It was made, or is also used, in another clone of the project.
- It belongs to the branch that the folder you cloned is on now. A database that you made in that folder goes only once its branch is deleted.
- You deleted the branch, but its worktree goes on with another one. The app in that worktree can still use the database. `prune` says where that is, and drops the database only when you name it.
- It is from before Branchkit recorded which clone it belongs to. Run `branchkit new` in its worktree to record that.

A copy that you made of a dropped database, with `new --from`, is a full copy, so it stays.

To drop a database that `prune` leaves alone, or a checkpoint that stayed behind, run `branchkit`, select it and press `enter`.

## When you moved or renamed something

- **You deleted a worktree's folder by hand.** Git still has a record of it. Run `git worktree prune` first.
- **You moved the folder of a worktree.** Run `git worktree repair` in it, and it is found again.
- **You renamed the branch.** `prune` says so: `branch add-login still exists (it was called add-sale)`. A branch that is not there `is gone too`. It says `was deleted or renamed` when the database is from
  before Branchkit could tell these apart.
- **You moved the whole repo.** Run `branchkit new` in its worktrees again, because a copy at another place counts as another clone.

`prune` looks again right before each drop, and skips a database that changed since you saw the list. When one drop fails, it goes on with the others, names the one that failed and exits with 1.
