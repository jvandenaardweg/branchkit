# Install, update or uninstall Branchkit

```bash
curl -fsSL https://branchkit.dev/install.sh | sh
```

You need macOS 13 or newer, or Linux, with git. Your Postgres has to be version 13 or newer, with a role
that can create databases. You don't need Node, `pg_dump` or anything else.

## What the script does

- It downloads the program for your system, 34 to 46 MB, and checks its sha256.
- It puts the program at `~/.local/share/branchkit/branchkit`, and links `~/.local/bin/branchkit` to it.
- It installs the [skill for coding agents](ai-agents.md), and adds `~/.local/bin` to your `PATH`.

It never uses sudo. It never replaces a `branchkit` that it did not install, such as the one an early
build of the desktop app put there. That one is called `branchkit-desktop` now.

To do the last step yourself, without the skill and the change to your `PATH`:

```bash
curl -fsSL https://branchkit.dev/install.sh | sh -s -- --cli-only
```

## Read the script first

Download it, read it, then run what you read:

```bash
curl -fsSL https://branchkit.dev/install.sh -o install.sh
less install.sh
sh install.sh
```

## Check where the program came from

The checksum is in the script itself, so it catches a damaged download. Both files come from the same
GitHub release, so it can't tell you whether to trust that release.

For that, releases after 0.1.0 are signed. GitHub's [`gh`](https://cli.github.com), signed in to any
account, can check that the program was built on GitHub from this repository and not changed since:

```bash
gh attestation verify ~/.local/share/branchkit/branchkit --repo jvandenaardweg/branchkit
```

It proves where the file came from, not that the code in it is safe. The licenses of what is inside the
program are beside it, in `LICENSES.txt`.

## Update Branchkit

```bash
branchkit update
```

It installs the newest version, and says what changed since yours. When something no longer works as it did,
it shows what and asks first. Where nobody can answer, or with `--json`, it then refuses without `--yes`.

- `branchkit update --check` only shows what changed, without installing it.
- `branchkit changelog` shows again what the last update brought. `branchkit changelog 0.8.0` shows
  everything since 0.8.0.
- In the list that `branchkit` opens, press `v` when there is a newer version. It shows the changes and asks.

The download has to match its checksum and start once before it replaces the old program. The old one stays
beside it as `branchkit.previous`, or `branchkit.previous.cjs` for the version for Node. The agent skill is updated
too, unless you changed it. A `branchkit` that the install script did not install is left to whatever did.

### How it knows about a new version

Once a day, while a command of yours runs, Branchkit asks for one small file, `latest.json`. When there was
no answer, it tries again after an hour. It sends nothing about you or your project, and nothing runs in the
background. A command that is done sooner waits for the answer, for 1 second at most. When there is a newer
version, one command a day ends with a few lines on stderr that say how much changed.

Coding agents get one line of their own, also with `--json`. The skill has them tell you about it when they are
done, and they update only when you say yes. In the day after an update that breaks something, every session of Claude
Code, Codex, GitHub Copilot and OpenCode hears that once, since it can still work from the old skill. Other agents don't
say which session runs a command, so there only the first one hears it.

Scripts, CI, `branchkit run`, `branchkit feedback` and the git hook never look and never say anything. To turn
all of this off, set `BRANCHKIT_NO_UPDATE_CHECK=1`.

## Uninstall Branchkit

First drop the databases that Branchkit made. Run `branchkit rm` in each worktree, and then this:

```bash
branchkit prune
```

What that leaves alone, you can drop in the list that `branchkit` opens. In each repo with the
[git hook](switch-branches.md), also take that out, or git prints an error at every switch:

```bash
branchkit hook remove
```

Then remove what is left on your server. Here your dev database is `shop_dev`:

```bash
psql -d postgres -c 'DROP DATABASE shop_snapshot'
psql -d shop_dev -c 'DROP FUNCTION IF EXISTS pg_catalog.branchkit_count'
psql -d postgres -c 'DROP ROLE IF EXISTS branchkit_counter'
```

The last two are only there if you turned on [shared ids](merge.md#share-ids-between-branches). Now the setup, in the
folder you cloned, for each repo:

```bash
rm -f .git/branchkit.json .git/branchkit-repo-id
```

And the program with its skill:

```bash
rm -r ~/.local/bin/branchkit ~/.local/share/branchkit ~/.cache/branchkit
rm -r ~/.claude/skills/branchkit
rm -rf ~/.agents/skills/branchkit ~/.codex/skills/branchkit ~/.config/opencode/skills/branchkit
```

If you said yes to a coding agent in `branchkit init`, two more things stay until you remove them: the
`Bash(branchkit …)` rules in `~/.claude/settings.json`, and the note in `AGENTS.md` or `CLAUDE.md`. So does
the `PATH` line that the script put in your shell's startup file.

## pg_dump and pg_restore

Branchkit uses these two to make a full copy of a database, also when your Postgres runs in Docker. It also asks
`pg_dump` whether the tables of your dev database changed. The program has its own, which work with Postgres 13
to 19. It writes them to `~/.cache/branchkit/own-tools` when it first needs them, or to a temporary folder
where a sandbox keeps that one closed.

It uses the ones on your computer in two cases:

- **Your Postgres is newer than 19.**
- **The connection can have to be encrypted.** That is when the connection string or `$PGSSLMODE` asks for it, or when
  neither says anything and the server is on another machine. If plain text is fine there, add
  `sslmode=disable` to the connection string.

They have to be of your server's major version or a newer one. You can have several versions side by side:
Branchkit picks the right one. Without them, `new` and `reset` still work, with a warning that the data can be older.
Commands that make a full copy stop and say what to install.

- **macOS**: `brew install postgresql@16`. `branchkit init` offers to run it.
- **Debian and Ubuntu**: `sudo apt install postgresql-client-16`. When your release doesn't have that
  version, add PostgreSQL's own repository first:

  ```bash
  sudo apt install postgresql-common ca-certificates
  sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh
  ```

- **Anywhere else**: name the folder with the tools in `branchkit init`, or set `BRANCHKIT_PG_DIR` to a folder that
  holds them as `16/bin/pg_dump`. Such a folder goes before the program's own tools.

## The version for Node

Alpine Linux and other systems without glibc have no program. There the script installs the same Branchkit as one
JavaScript file, `~/.local/share/branchkit/branchkit.cjs`. It needs Node 22 or newer, and it always uses the
[`pg_dump` and `pg_restore`](#pg_dump-and-pg_restore) on your computer.

- It runs on the Node that is active in the folder you are in. Where a project uses one older than 20, it
  says so and stops. Use a newer one for that command, such as `nvm exec 22 branchkit new`.
- Versions 0.2.0 and older were this file on every system. On a system that has a program, two updates bring you there: the
  first one installs the newest version for Node, the second one the program. Running the install script again does it at once.
- The licenses of the packages in the file are at its end.
