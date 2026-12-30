# Save a checkpoint and go back to it

Save a checkpoint before a migration, a seed or a big update. If it goes wrong, one command brings you back to that moment.
And if you don't have a checkpoint, you can still give the branch a fresh copy of your dev database.

All of this is about the database of the branch you're on. Your dev database and other branches stay as they are.

## Save a checkpoint

Give it a name that says which moment it is:

```bash
branchkit checkpoint save before-rename
```

```text
saved checkpoint "before_rename" of shop_dev_fix_tax
```

Branchkit writes the name with an underscore, because it becomes part of the name of a database. You can type it either way.

The checkpoint is a full copy, kept beside the database, and you can save as many as you like. It has only the database and
not your code, so it helps to commit your code first.

A coding agent saves one by itself before a change that is hard to undo. You can also ask it to "save a checkpoint first", or to
"go back to the checkpoint".

To see which ones you have, run `branchkit checkpoint ls`:

```text
NAME           SAVED
before_rename  just now
```

## Go back to a checkpoint

```bash
branchkit checkpoint restore before-rename
```

This replaces what is in the database now, so it asks first, and says which rows are not in the checkpoint. After your yes it
says:

```text
restored shop_dev_fix_tax to checkpoint "before_rename"
```

The tables, the rows and the list of migrations that were run are now as they were. The checkpoint stays, so you can go back
to it again.

If you added a migration file in the meantime, that file is still in your code. `branchkit status` then says that it is
pending. Change or delete the file, and run your migrations again.

If you are here because Prisma wants to reset your database, read [how to keep your
data](https://branchkit.dev/blog/prisma-reset-keep-your-data).

## Drop a checkpoint

When you don't need it any more:

```bash
branchkit checkpoint rm before-rename
```

When you drop the database of a branch with `rm` or `prune`, Branchkit drops its checkpoints too. A `reset` keeps them.

## Start again with a fresh copy

```bash
branchkit reset
```

This replaces the database of the branch with a new copy of your dev database. Everything the branch did to its data is then
gone, so it asks first, and says which rows your dev database doesn't have. You get your dev database as it is now, not as it was when the branch began. Your app loses its
connection to the branch's database, so you may have to start it again.

For another branch, name it: `branchkit reset add-sale`.

If you want what is new in your dev database but also keep what the branch did, use
[`branchkit sync`](merge.md#bring-your-dev-databases-changes-into-a-branch) instead.

## Start from another branch

Sometimes a new branch builds on the data of another one. Copy that database instead of your dev database:

```bash
branchkit new --from add-sale
```

```text
created shop_dev_new_cart
  a copy of shop_dev_add_sale
```

This works on a branch that has no database yet.

## Go back with your dev database

Checkpoints are for the databases of branches. Your dev database has other ways back, depending on what changed it:

- After a merge, `branchkit merge --undo` [takes it back](merge.md#take-a-merge-back).
- After a promote, `branchkit promote --undo` [puts the old database back](promote.md#take-a-promote-back).
- For anything else, make a backup first: run `branchkit`, press `enter` on your dev database and choose `back up`.

To put a backup back or to drop it, press `enter` on the backup in that same list.

## Details

### Apps that are connected

Postgres can't copy a database that is in use. So saving a checkpoint, going back to one, `reset` and `new --from` close the
connections to that database for a moment. The page on how it works has [all commands that
do](how-it-works.md#which-commands-close-connections).

An app that can't handle that stops, such as one with a `pg.Pool` without an `error` listener. Start it again. If something
connects at that very moment and Postgres refuses, nothing has changed, and you can try again.

### Room on your disk

A checkpoint takes as much room as the database. On Postgres 18 with a disk that can [share files between
copies](how-it-works.md#how-long-a-copy-takes), it takes none until something changes.

A `reset` or a restore needs room for both copies for a moment. The new one is finished before the old one goes, so when it
fails, your database is still as it was.

### Copy everything again

Branchkit normally [copies only the rows that changed](how-it-works.md#why-there-is-a-snapshot) since its last copy. To copy
all of your dev database again, use `branchkit reset --fresh` or `branchkit new --fresh`.

### With the desktop app

The desktop app doesn't know about checkpoints. When you drop a branch there, its checkpoints stay behind. Drop them in the
list that `branchkit` opens.
