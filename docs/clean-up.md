# Clean up the databases of deleted branches

When you delete a branch or a worktree, its database stays on your Postgres server. `branchkit prune` finds those databases,
and drops them after a yes.

## Drop what deleted branches left behind

Run this in any folder of the project:

```bash
branchkit prune
```

```text
1 database whose worktree or branch is gone:

  shop_dev_new_cart
    7.8 MB · created just now · branch new-cart is gone
    with its 1 checkpoint: before_seed

Left alone:
  shop_dev_fix_tax  1 open connection (psql)

? This DROPS 1 database and 1 checkpoint. There is no backup of them. Continue? [y/N]
```

It asks once, for all of them. If one has data that you want to keep, say no. On your main branch, you can still [merge
it](merge.md) by the name of the deleted branch:

```bash
branchkit merge new-cart
```

You can leave this to your coding agent. It shows you the whole list first, and drops only the databases you agree to. It also
asks about the database before it removes a worktree or a branch.

To look without the question, use `branchkit prune --dry-run`. To drop only some, name them:
`branchkit prune shop_dev_new_cart`.

## Drop the database of one branch

If you are done with the data but the branch is still there, use `rm`. This drops the database of the branch you're on, with
its checkpoints. The branch itself stays. It asks first: it says which rows you would lose, and warns you when a merge left
rows of the branch behind.

```bash
branchkit rm
```

```text
warning: 1 row is only in shop_dev_fix_tax: the last merge into shop_dev left it behind
only in shop_dev_fix_tax, compared with shop_dev: 1 new row in products

? This DROPS database "shop_dev_fix_tax" and its checkpoints. Continue? [y/N]
```

For another branch, name it: `branchkit rm add-sale`.

A changed row can also be one that changed in your dev database since the branch began. When one of the two databases is larger
than 1 GB, `rm` doesn't compare them, as that takes too long. Then `branchkit diff` shows the rows.

When you cloned the project twice, both clones can work with the same database of a branch. Then `rm` says where the other one
uses it, such as `another clone of this repository still uses shop_dev_fix_tax: ~/shop-2 (fix-tax)`. With `--yes` it also needs
`--even-if-used`. The same goes for `reset`, as that replaces the data of both.

## Keep a database whatever happens

```bash
branchkit protect
```

```text
protected shop_dev_add_sale: nothing drops or replaces it until `branchkit unprotect`
```

`rm`, `reset`, `prune`, `checkpoint restore` and a merge into it now all refuse. `branchkit ls` and `branchkit status` show a
🔒 after its name. For another branch, name it: `branchkit protect add-sale`.

## Let `new` clean up by itself

If you make many branches, you can have `branchkit new` do the cleaning. This is off until you turn it on:

```bash
branchkit config set auto-prune on
```

From then on, every `new` in this clone looks for databases that `prune` would list. When it first sees one, it says so:

```text
note: the worktree or branch of shop_dev_add_login is gone, so `branchkit new` drops it after 7 days.
To keep it: `branchkit protect shop_dev_add_login`
```

The first `new` after those 7 days drops it with its checkpoints, and says that it did. **There is no backup.**

If you check the branch out again within those days, `new` gives you the same database.

## Details

### What `prune` leaves alone

It only drops a database that was made for a worktree or branch of this clone, when git no longer has that. It leaves a
database alone, and says why, when:

- it is protected, or something is connected to it
- it was made in another clone of the project, or is also used there
- it belongs to the branch that the folder you cloned is on now
- it was made in the folder you cloned, and its branch still exists
- its branch is deleted, but its worktree goes on with another branch
- an old version of Branchkit made it, and didn't record which clone it belongs to

The app in a worktree that went on with another branch can still use the old database. `prune` says where that is, and drops
the database only when you name it. For a database of an old version, run `branchkit new` in its worktree to record the
clone.

A copy that you made of a dropped database, with `new --from`, is a full copy, so it stays.

To drop a database that `prune` leaves alone, or a checkpoint that stayed behind, run `branchkit`, select it and press
`enter`.

### When you deleted the folder of a worktree

Git still has a record of a worktree whose folder you deleted by hand. Run `git worktree prune` first, and then
`branchkit prune` finds its database.

### When you moved or renamed something

After you move the folder of a worktree, run `git worktree repair` in it, and Branchkit finds it again. After you move the
whole repo, run `branchkit new` in its worktrees again, because a copy at another place counts as another clone.

When you renamed the branch, `prune` says so: `branch add-login still exists (it was called add-sale)`. When the worktree and
the branch are both gone, it says `branch new-cart is gone too`. When Branchkit can't tell whether a branch was deleted or
got another name, it says `was deleted or renamed`.

### What `new` leaves alone

With `auto-prune` on, `new` leaves alone whatever `prune` leaves alone. It also keeps a database with rows that the last
merge left behind, which only `prune` drops. When you deleted the folder of a worktree by hand, it only names the database,
until you run `git worktree prune`.

The 7 days start again for a database that was in use. Nothing runs in the background, so without a `new` nothing is dropped.
While `auto-prune` is off, `new` only says how many databases `prune` would list.

### While `prune` runs

It looks again right before each drop, skips a database that changed since you saw the list, and never disconnects anybody.
When one drop fails, it goes on with the others, names the one that failed and exits with 1.

### When a command was stopped

A command that you stop with `ctrl+c`, or that is killed, says so on its last line. This is a `reset` that was stopped:

```text
→ update shop_snapshot from shop_dev (changed rows)
→ refresh shop_snapshot from shop_dev (full copy: base's schema changed)
stopped before it was done
```

Branchkit makes a new snapshot, a new dev database and a backup under another name first, and only puts one in place when
it is complete. So none of those is ever half a copy. What was copied until the stop can stay on your server, under a name
such as `shop_snapshot_next`. Nothing of yours is only in it. `branchkit ls` counts it, and names it below the list:

```text
Unfinished: shop_snapshot_next (870 MB), left by a stopped command. `branchkit prune` drops it.
```

`branchkit prune` shows it with the databases of deleted branches, and drops it after the same yes. The next command that
makes the same copy drops it too. A copy that another command is still making is not in `ls`, and `prune` leaves it alone.
