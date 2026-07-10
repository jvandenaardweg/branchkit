# @pg-worktrees/desktop

A standalone Electron app (macOS + Linux) that brings database branching to your local Postgres:
every git worktree/branch works against its own database branch — instantly cloned from
an idle snapshot of a base database — so parallel branches never stomp each other's
schema or migration history. It manages databases, never worktrees. Multi-project:
point it at any repo + Postgres server.

It is built on `@pg-worktrees/core` (the naming/migration/DB-ops source of truth). No
Docker: all SQL runs through the `pg` client in-process and dump/restore uses **bundled**
`pg_dump`/`pg_restore`.

## Develop

From the repo root (`pnpm install` once, Node >= 24):

```bash
pnpm --filter=@pg-worktrees/desktop dev        # electron-vite dev (HMR)
pnpm --filter=@pg-worktrees/desktop type-check
pnpm --filter=@pg-worktrees/desktop test       # vitest (main-process unit tests)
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
pnpm --filter=@pg-worktrees/desktop vendor:pg   # writes resources/pg/<platform>-<arch>
```

If a binary is missing for the running platform, `refresh`/`backup`/`promote` fail with a
clear message (the pg-client-only actions — create/drop/list/topology — still work).

## Build & distribute

```bash
pnpm --filter=@pg-worktrees/desktop compile                    # bundle main/preload/renderer
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm --filter=@pg-worktrees/desktop pack:dir   # unsigned .app
pnpm --filter=@pg-worktrees/desktop dist                       # dmg + zip for the host arch (CI passes --arm64 --x64)
```

Signing + notarization are wired in `electron-builder.yml` (`notarize: true`) but skip
silently when the credentials are absent — a local unsigned `dist` still works. To ship
signed builds, provide in the environment:

- `CSC_LINK` / `CSC_KEY_PASSWORD` — Developer ID Application cert.
- `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` — notary credentials.

Auto-update uses `electron-updater` against GitHub Releases (`publish` in
`electron-builder.yml` — set `owner`/`repo` before publishing). Update status streams to the
renderer; a check runs on launch in packaged builds.
