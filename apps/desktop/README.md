# Branchkit desktop app (beta)

> **Beta.** The [`branchkit` CLI](../cli/README.md) is the main way to use Branchkit, also
> with AI agents. This app is a window onto the same databases, for people who want to see
> them. It has no release yet: build it from source.

A standalone Electron app (macOS + Linux) that brings database branching to your local Postgres:
every git worktree/branch works against its own database branch — instantly cloned from
an idle snapshot of a base database — so parallel branches never stomp each other's
schema or migration history. It manages databases, never worktrees. Multi-project:
point it at any repo + Postgres server.

It is built on `@branchkit/core` (the naming/migration/DB-ops source of truth). No
Docker: all SQL runs through the `pg` client in-process and dump/restore uses **bundled**
`pg_dump`/`pg_restore`.

## Develop

From the repo root (`pnpm install` once, Node >= 24):

```bash
pnpm --filter=@branchkit/desktop dev        # electron-vite dev (HMR)
pnpm --filter=@branchkit/desktop type-check
pnpm --filter=@branchkit/desktop test       # vitest (the main process, and every screen in Chrome)
```

## Configure a project

On first run the app shows an empty state. **Add project** captures:

- **Repository directory** — absolute path to the git repo whose worktrees/branches are
  discovered; each gets its own database branch.
- **Base connection string** — `postgres://user:pass@host:port/db`. Stored encrypted via
  Electron `safeStorage` (macOS Keychain / the Linux secret service; never written to
  disk in plaintext). The
  role must be able to `CREATE DATABASE` and terminate connections (superuser is simplest).
  Use **Test connection** to verify.
- **Database naming** — base / snapshot / worktree-prefix / backup-infix.
- **Migrations** — `prisma` (configurable migrations path) or `none`. With `none`, drift
  detection and the promote guard are disabled and promote is allowed with a warning.
- **Injection** — after `create`, always show/copy the per-worktree connection string;
  optionally also write it into a file+key inside the worktree (e.g. `.env` / `DATABASE_URL`).

### The four database roles (all on one Postgres server)

| Role | Name pattern | Purpose |
|---|---|---|
| base | `<baseDbName>` | Authoritative live dev DB; source of truth. |
| snapshot | `<snapshotDbName>` | Idle copy of base; the clone template. |
| worktree | `<devDbPrefix><branch-slug>` | Per-worktree clone (`CREATE DATABASE … TEMPLATE snapshot`). |
| backup | `<baseDbName><backupInfix><timestamp>` | Safety copy of base, taken automatically before a promote. |

## Promote and migration guarding

Branchkit **never diffs schemas or writes DDL** — all schema movement is a wholesale
`pg_dump | pg_restore` or a template copy, and it never runs `prisma migrate` or
`drizzle-kit migrate` for you. Instead, merge-back is gated by your migration history:

| Stack | Database branching | Migration guarding |
|---|---|---|
| **Prisma** | ✓ | ✓ full — drift-aware promote, optional per-branch shadow DB |
| **Drizzle** (`drizzle-kit`) | ✓ | ✓ full — drift-aware promote |
| **Anything else** | ✓ | — promote proceeds with a "schema safety unverified" warning |

The adapter is auto-detected on setup and can be switched anytime in project settings.

Before a promote, the branch's applied migrations are compared to your **primary
checkout's** on-disk migrations, and promote is refused if the branch is:

- **ahead** — has migrations main doesn't (unmerged work),
- **behind** — is missing migrations main already has,
- **behind origin** — your main checkout lacks migrations already on origin's default
  branch (as last fetched; pull main first), or
- **pending** — has migrations on disk not yet applied.

So a promote can never rewrite schema your migration history doesn't describe — and a
backup is taken first, so it's reversible.

> **Note:** your Prisma datasource / `drizzle.config.ts` must read the connection from
> env (e.g. `process.env.DATABASE_URL`) — a hardcoded URL bypasses the per-worktree
> connection Branchkit injects.

## The app's command-line tool

The app has its own CLI, **`branchkit-desktop`**, used by the hooks below. It is not the
standalone [`branchkit` CLI](../cli/README.md), which is the main way to use Branchkit and
has different commands. Both can be installed side by side.

Install it from **Settings → "Install command-line tool"**
— Docker-free, and sharing the app's exact naming and safety logic:

```bash
branchkit-desktop ensure  --worktree <path>   # clone the branch DB if missing + write .env.local
branchkit-desktop status [--data] [--fetch]   # this branch's DB + migration drift (same verdict as the app)
branchkit-desktop list [--json]               # list branch databases with provenance
branchkit-desktop create | drop | promote [branch]   # re-clone / drop / promote a branch's DB (guarded, confirmed)
branchkit-desktop refresh                     # rebuild the snapshot from base
branchkit-desktop backup [list|drop|restore]  # manage timestamped backups of base
branchkit-desktop orphans | sweep             # find / drop clone DBs whose worktree is gone
branchkit-desktop removed --worktree <path>   # worktree gone: auto-drop (opt-in) or mark for sweep
branchkit-desktop hook <claude|codex|cursor|conductor>   # print the hook config for that tool
branchkit-desktop claude-create | claude-remove | codex-setup   # agent-hook entry points (run by the hooks)
```

Every command has `--help`, and every non-hook command takes `--json`; destructive ones
confirm on a TTY and take `--yes` for scripts. `promote --fetch` / `status --fetch` fetch
origin first; `status --data` also diffs table data against base. Set `BRANCHKIT_PG_DIR`
to point the CLI at a directory of `pg_dump`/`pg_restore` binaries. Long operations show a live checklist with byte-level progress.
Connection resolves from `--url` → `$DATABASE_URL` → your primary checkout's `.env`.

## Zero-click provisioning for agents & worktrees

Wire `branchkit-desktop` into your tool's worktree lifecycle and every new worktree provisions its
own database and writes its own `DATABASE_URL` (plus `SHADOW_DATABASE_URL` if enabled);
deleted worktrees can auto-drop their databases. Never copy a connection string again.

- **Claude Code** — `WorktreeCreate`/`WorktreeRemove` hooks in `.claude/settings.json`.
  Auto-detected and merged.
- **Cursor** — an `ensure` setup step in `.cursor/worktrees.json`. Auto-detected and
  merged (no removal hook).
- **OpenAI Codex** — a `SessionStart` hook in `.codex/hooks.json`. Auto-detected and
  merged (no removal hook; Codex's own app-managed detached-HEAD worktrees are skipped,
  and Codex asks you to trust the hook once via `/hooks`).
- **Conductor** — a `.conductor/settings.toml` snippet the app prints for you to paste.

The app can also poll for new/removed worktrees as a backstop. Everything automatic
(`autoEnsure`, `autoDrop`, `shadowDb`) is **off by default**.

## Constraints

- **macOS (arm64 + x64) and Linux (x64, AppImage)**, Postgres-only.
- **One Postgres server per project.** Base, snapshot, all worktree clones and backups
  must live on the same server — `CREATE DATABASE … TEMPLATE` cannot cross servers.
- **Minimum server version: PostgreSQL 13** (`DROP DATABASE … WITH (FORCE)`). The bundled
  `pg_dump`/`pg_restore` are a recent major (≥ any supported server), as recommended.
- The app never creates or removes worktrees — it discovers them via `git worktree list`.

## Bundled pg binaries

`refresh` / `backup` / `promote` shell out to `pg_dump | pg_restore`, bundled per
platform+arch under `resources/pg/<platform>-<arch>/<major>/{bin,lib}` (self-contained,
relocated to `@loader_path` on macOS / `$ORIGIN` rpaths on Linux) and copied into the
packaged app's resources via per-platform electron-builder `extraResources`. Every
shipped bundle is re-vendored in CI at release time; the `darwin-arm64` tree is also
committed as a dev seed, so on Apple Silicon a fresh clone works out of the box (see
`resources/pg/README.md`).

For local dev on any other platform+arch, populate the bundles **once** from a host
PostgreSQL install:

```bash
pnpm --filter=@branchkit/desktop vendor:pg   # writes resources/pg/<platform>-<arch>
```

If a binary is missing for the running platform, `refresh`/`backup`/`promote` fail with a
clear message (the pg-client-only actions — create/drop/list/topology — still work).

## Build & distribute

```bash
pnpm --filter=@branchkit/desktop compile                    # bundle main/preload/renderer
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm --filter=@branchkit/desktop pack:dir   # unsigned .app
pnpm --filter=@branchkit/desktop dist                       # dmg + zip for the host arch (CI passes --arm64 --x64)
```

Signing + notarization are wired in `electron-builder.yml` (`notarize: true`) but skip
silently when the credentials are absent — a local unsigned `dist` still works. To ship
signed builds, provide in the environment:

- `CSC_LINK` / `CSC_KEY_PASSWORD` — Developer ID Application cert.
- `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` — notary credentials.

Auto-update uses `electron-updater` against the app's own beta channel: the `desktop-beta`
prerelease on GitHub (`publish` in `electron-builder.yml`), filled by `release-desktop.yml`. The
repository's "latest" release belongs to the CLI and is never read. No version is out yet; see
[Releasing](../../CONTRIBUTING.md#releasing). Update status streams to the
renderer; a check runs on launch in packaged builds.
