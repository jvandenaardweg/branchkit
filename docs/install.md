# Install, update or uninstall Branchkit

One command installs Branchkit on macOS 13 or newer and on Linux. You need git, and a Postgres of version 13 or newer on your
computer or in Docker.

## Install Branchkit

1. Run the install script:

   ```bash
   curl -fsSL https://branchkit.dev/install.sh | sh
   ```

2. Check that it works. If your terminal can't find `branchkit` yet, open a new one first:

   ```bash
   branchkit --version
   ```

   ```text
   0.9.0 (macOS 27.0, arm64)
   ```

3. Go to your project, and set it up:

   ```bash
   branchkit init
   ```

Then [give your first branch its own database](README.md#give-a-branch-its-own-database).

### Let your coding agent install it

Your agent can do this for you. Open it in your project, and paste this:

```markdown
Install the branchkit CLI with
`curl -fsSL https://branchkit.dev/install.sh | sh`,
then run `branchkit skill` and follow it whenever work touches the database.
If this project uses Postgres, offer to give this branch its own copy now.
```

### What the script does

- It downloads Branchkit for your system, 34 to 46 MB, and checks its sha256.
- It puts it at `~/.local/share/branchkit/branchkit`, and links `~/.local/bin/branchkit` to that.
- It installs the [skill for coding agents](ai-agents.md). With that, your agent asks which database to use before it changes
  one, and knows the commands.
- It adds `~/.local/bin` to your `PATH`.

[The script](https://branchkit.dev/install.sh) never uses sudo, and never replaces a `branchkit` that it did not install. To
leave out the skill and the change to your `PATH`, run it like this:

```bash
curl -fsSL https://branchkit.dev/install.sh | sh -s -- --cli-only
```

## Update Branchkit

```bash
branchkit update
```

This installs the newest version and says what changed since yours. If something no longer works as it did, it shows what and
asks first.

To see the changes without installing them, run `branchkit update --check`. When you have the newest version, that
shows again what the last update brought. [GitHub](https://github.com/jvandenaardweg/branchkit/releases) has the changes of every version.

### How you hear about a new version

Once a day, a command of yours also looks whether there is a newer version. If there is, it ends with a few lines on stderr
that say how much changed, also with `--json`. A coding agent gets one line. It tells you about the new version when its work
is done, and only updates after your yes.

To turn this off, set `BRANCHKIT_NO_UPDATE_CHECK=1`.

## Uninstall Branchkit

Work from the inside out: first the databases, then the setup, and Branchkit itself last.

1. Drop the databases that Branchkit made. Run `branchkit rm` in each worktree, and then this:

   ```bash
   branchkit prune
   ```

   If it leaves one alone, you can drop that in the list that `branchkit` opens.

2. Take out the [git hook](switch-branches.md) in each repo that has it. Otherwise git prints an error at every switch:

   ```bash
   branchkit hook remove
   ```

3. If you ever ran `promote`, there are backups of your dev database too. Run `branchkit`, select one, press `enter` and
   choose `rm`.

4. Remove what is left on your server. `branchkit ls` names the snapshot under `Not listed`. In this example your dev
   database is `shop_dev`:

   ```bash
   psql -d postgres -c 'DROP DATABASE shop_snapshot'
   psql -d shop_dev -c 'DROP FUNCTION IF EXISTS pg_catalog.branchkit_count'
   psql -d postgres -c 'DROP ROLE IF EXISTS branchkit_counter'
   ```

   The last two are only there if you turned on [shared ids](shared-ids.md).

5. Remove the setup, in the folder you cloned, for each repo:

   ```bash
   rm -f .git/branchkit.json .git/branchkit-repo-id
   ```

6. Remove Branchkit itself, with its skill:

   ```bash
   rm -r ~/.local/bin/branchkit ~/.local/share/branchkit ~/.cache/branchkit
   rm -r ~/.claude/skills/branchkit
   rm -rf ~/.agents/skills/branchkit ~/.codex/skills/branchkit ~/.config/opencode/skills/branchkit
   ```

The `PATH` line in your shell's startup file is yours to remove. If you said yes to a coding agent in `branchkit init`, so
are the `Bash(branchkit …)` rules in `~/.claude/settings.json` and the note in `AGENTS.md` or `CLAUDE.md`.

## Details

### Your Postgres role

The role in your connection string has to be allowed to create databases. The default role of a Homebrew or Docker Postgres
is.

### pg_dump and pg_restore

These two tools of Postgres make a full copy of a database. Branchkit brings its own, which work with Postgres 13 to 19, also
when your Postgres runs in Docker. So you normally don't have to install them.

You do need them on your computer in three cases:

- Your Postgres is newer than 19.
- The connection may have to be encrypted, as explained below.
- You use [the version for Node](#alpine-linux-and-the-version-for-node).

They have to be of your server's major version or a newer one. If you have several versions, Branchkit picks the right one.

On macOS, `branchkit init` offers to install them, or you do it yourself:

```bash
brew install postgresql@16
```

On Debian and Ubuntu:

```bash
sudo apt install postgresql-client-16
```

If your release doesn't have that version, add PostgreSQL's own repository first:

```bash
sudo apt install postgresql-common ca-certificates
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh
```

Anywhere else, name the folder with the tools in `branchkit init`. You can also set `BRANCHKIT_PG_DIR` to a folder that holds
them as `16/bin/pg_dump`. Such a folder goes before Branchkit's own tools.

Without the tools, `new` and `reset` still work, but they warn you that the data can be older. A command that needs a full
copy stops, and says what to install.

Branchkit keeps its own tools in `~/.cache/branchkit/own-tools`, or in a temporary folder when a sandbox keeps that one
closed.

### Encrypted connections and pg_dump

Branchkit's own `pg_dump` can't encrypt a connection. So it uses yours when the connection string or `$PGSSLMODE` asks for
encryption. It does the same when neither says anything and the server is on another computer. If plain text is fine there,
add `sslmode=disable` to the connection string.

### Alpine Linux and the version for Node

The normal version of Branchkit doesn't run on Alpine Linux and other systems without glibc. There the script installs a
version for Node, at `~/.local/share/branchkit/branchkit.cjs`. You need Node 22 or newer for it, and `pg_dump` and
`pg_restore` on your computer.

It runs on the Node that is active in the folder you are in. If a project uses an older one, run the command with a newer
one, such as `nvm exec 22 branchkit new`.

### What an update does

The download has to match its checksum and start once before it replaces the old version. The old one stays beside it as
`branchkit.previous`, or `branchkit.previous.cjs` for the version for Node. The agent skill is updated too, unless you
changed it.

If nobody can answer the question about a change that breaks something, or with `--json`, the update refuses without `--yes`.
A `branchkit` that the install script did not install is left to whatever did.

### What the daily look sends

Branchkit asks for one small file, `latest.json`, and sends nothing about you or your project. Nothing runs in the
background. A command waits for the answer for 1 second at most, and after no answer Branchkit tries again an hour later.
Scripts, CI, `branchkit run`, `branchkit feedback` and the git hook never look.
