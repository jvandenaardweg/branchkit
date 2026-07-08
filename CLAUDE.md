# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`pg-worktrees` is a **database branching tool for local Postgres** — not a worktree
manager. It lets you branch the database the way you branch code: every git
worktree/branch gets its own database branch, instantly cloned from an idle snapshot of
a base database, so parallel branches never stomp each other's schema or Prisma
migration history. Git worktrees/branches are only how database branches are named and
discovered — the tool manages databases and never creates or removes worktrees. It
targets a **Prisma-based** managed repo (the default base DB is `app_development`).

The repo has been reshaped from an extracted in-repo dev tool into a standalone,
multi-project **Electron app** (`apps/desktop`). The earlier Next.js reference UI
(`apps/worktree-ui`) has been retired — `apps/desktop` is now the app, and it runs
all DB operations in-process against bundled `pg_dump`/`pg_restore` (no Docker).

## Commands

Node >= 24 (`nvm use` reads `.nvmrc`), pnpm workspaces + Turborepo. Run from repo root:

```bash
pnpm install
cp .env.example .env      # point DATABASE_URL at your local Postgres
pnpm desktop              # start the Electron app (electron-vite dev)

pnpm type-check           # tsc --noEmit across workspaces
pnpm lint                 # biome lint --write across workspaces
pnpm format               # biome check --write across workspaces
pnpm test                 # turbo run test (vitest; packages/core and apps/desktop)
```

The Electron app is built/packaged from `apps/desktop` (`pnpm --filter=@pg-worktrees/desktop compile` / `dist`), not via the turbo `build` task.

Single test (tests live in `packages/core` and `apps/desktop`):

```bash
pnpm --filter=@pg-worktrees/core exec vitest run src/worktree-naming.test.ts
pnpm --filter=@pg-worktrees/core exec vitest run -t "assessMigrationStatus"   # by name
pnpm --filter=@pg-worktrees/desktop exec vitest run src/main/actions.test.ts
```

Database CLI (root scripts load `.env` via dotenv; each targets a worktree by path):

```bash
pnpm worktree:db:list
pnpm worktree:db:refresh                      # rebuild snapshot from base (pg_dump | pg_restore)
pnpm worktree:db:create   -- --worktree <path>   # drop + re-clone from snapshot (destructive)
pnpm worktree:db:ensure   -- --worktree <path>   # idempotent: clone only if missing, never drops data
pnpm worktree:db:promote  -- --worktree <path>   # replace base + snapshot with this branch's DB
pnpm worktree:db:restore-backup -- <name>     # restore a backup over base + snapshot (preserves current base first)
pnpm worktree:db:drop     -- --worktree <path>
pnpm worktree:db:orphans                      # list worktree DBs whose worktree is gone
pnpm worktree:db:sweep    -- --yes            # drop all orphaned worktree DBs (protected ones skipped)
```

The CLI runs Postgres client tools (`psql`/`pg_dump`/`pg_restore`) inside an ephemeral
`postgres:16` Docker container reaching the host via `host.docker.internal`, so **Docker is
required** but a host-side psql install is not.

There is also a **Docker-free standalone CLI** (`apps/desktop/src/cli/`, bundled to
`resources/cli/pg-worktrees.cjs` by `pnpm --filter=@pg-worktrees/desktop build:cli`,
shipped in the app and installed onto PATH via Settings → "Install command-line tool"):

```bash
pg-worktrees ensure --worktree <path>    # idempotent provision + .env.local write (hook entry point)
pg-worktrees removed --worktree <path>   # worktree gone: drop (if project opted in) or mark for sweep
pg-worktrees list [--json]
pg-worktrees claude-create|claude-remove # Claude Code WorktreeCreate/Remove hook bodies (JSON stdin)
pg-worktrees hook <claude|cursor|conductor>  # print hook config snippets
# dev: pnpm --filter=@pg-worktrees/desktop exec tsx src/cli/index.ts <cmd> …
```

It resolves the connection from `--url` → `DATABASE_URL` → the primary checkout's `.env`,
and non-secret project settings from the app's `<userData>/cli-projects.json` export
(falling back to `defaultNamingForBase`-derived defaults), so CLI and app can never
derive different names or policies.

## Architecture

Three workspaces: `packages/core`, `packages/ui` (the shared shadcn/Base UI design system —
see "Desktop renderer UI conventions"), and `apps/desktop`. The critical rule is that **all naming
and migration logic lives in `packages/core` and is imported by both the CLI and the app**,
so the app can never predict a database name or promote-safety verdict that differs from what
the actual DB operations do.

### `packages/core` — framework-agnostic source of truth

- `src/worktree-db.ts` — the Docker/psql **CLI** that mutates databases (refresh / backup /
  drop-backup / create / ensure / drop / promote / list). `tsx`-run, self-documenting via the
  header comment.
- `src/worktree-ops.ts` — the **in-process** equivalent used by the desktop app: the same
  operations, but all SQL goes through an injected `PgConnector` and dump/restore through an
  injected `PgToolRunner`, emitting progress via `onEvent`. Both this and `worktree-db.ts`
  are guarded by the shared naming/migration logic (and both refuse to touch base/snapshot).
- `src/worktree-naming.ts` — the naming contract: `BASE_DB`, `SNAPSHOT_DB`,
  `DEV_DB_PREFIX`, `slugifyBranch`, `devDbNameForBranch`, backup naming, slug-collision
  detection. Has **no dependencies** so it is safe to import from both the tsx CLI and the app.
- `src/worktree-migrations.ts` — migration drift assessment (`assessMigrationStatus`,
  `migrationsBehind`, `listOnDiskMigrations`) that decides promote-safety.
- `src/env-injection.ts` — the env-file injector (`setEnvKey`, `injectConnection`, shadow
  `SHADOW_<key>` support) that writes a branch's `DATABASE_URL` into the worktree's
  `.env.local`. Node-only (fs) — unlike `worktree-naming`, never import it from the renderer.
- `src/worktree-provision.ts` — `provisionWorktreeDb`, the single ensure-or-create +
  optional-shadow + always-inject-env orchestrator. Every provisioning surface (app
  create/ensure actions, future CLI/hooks) must go through it so none can provision differently.
- `src/migration-adapter.ts` / `src/pg-ports.ts` — the `MigrationAdapter` (Prisma/none) and
  the `PgConnector`/`PgToolRunner` port interfaces the app injects into `worktree-ops`.
- `src/promote-presentation.ts` — pure `MigrationStatus → label/tone/verdict` functions
  (`promoteSafety`, `snapshotDriftStatus`, `migrationPillLabel`) so any UI renders the same
  promote-safety story. No React.

### `apps/desktop` — Electron app (main + preload + React 19 renderer)

A local, multi-project topology UI (React Flow). Config is stored via electron-store with the
connection secret encrypted through `safeStorage`; the graph is derived live from git and
Postgres catalogs.

- `src/main/` — Electron main process: `topology.ts` (assembles the graph from git + pg),
  `git.ts` / `pg-client.ts` (data sources), `pg-tool-runner.ts` (electron-free
  `pg_dump | pg_restore` runner over bundled binaries; `pg-tools.ts` is its thin electron
  path-resolution wrapper), `actions.ts` (maps an `ActionRequest` — incl. `ensure` — onto
  `worktree-ops`/`worktree-provision` and streams events), `config-store.ts`
  (+ `config-store-electron.ts` wiring) and its `store.ts` process-wide singleton,
  `migration-factory.ts`, `updater.ts`, `ipc.ts`, `index.ts`. Zero-click provisioning:
  `cli-config.ts` exports non-secret settings to `<userData>/cli-projects.json` for the
  standalone CLI; `cli-install[-model].ts` writes the `~/.local/bin/pg-worktrees` shim;
  `integration-templates.ts` / `integration-config.ts` / `integrations.ts` detect + merge
  hook config (`.claude/settings.json`, `.cursor/worktrees.json`) into the managed repo;
  `auto-provision-model.ts` / `auto-provision-service.ts` are the opt-in poll backstop
  (auto-ensure DB-less worktrees, auto-drop orphans; attempt caps + cooldown, active
  project only).
- Menu-bar tray (macOS): `topology-service.ts` owns the **single** active-project poll and
  pushes updates to both the renderer (IPC `topology:update`) and the tray, so the window and
  the menu bar never diverge and Postgres is queried once per interval (8s, backing off to 30s
  when unreachable); `action-service.ts` is the one entry point for running an action (shared by
  the window's IPC handler and the tray, one in-flight/cancel registry) and fires
  `notifications.ts` on completion; `tray.ts` renders the native menu from the pure
  `tray-model.ts` (which reuses `promote-presentation`, so the tray's verdicts match the window, and
  orders worktrees by last commit date like the dashboard). The menu-bar icon is the app's stack glyph
  (the sidebar `LayersIcon`) plus a status dot tinted by the worst project tone (green/amber/red/muted);
  the coloured dot rules out a template image, so a glyph is baked per tone × light/dark appearance
  (`tray-icons.ts` + `scripts/make-tray-icons.mjs`) and re-selected on `nativeTheme` changes.
  The active project is persisted (`lastActiveProjectId`) so the tray works with the window closed.
- `src/preload/index.ts` — `contextBridge` exposing a typed `window.api`.
- `src/shared/` — `api.ts` (the IPC channel contract) and `domain.ts` (shared types; the
  migration/provenance/drift types are **type-only re-exports from core**, not re-declared).
- `src/renderer/` — the React UI (components / hooks / lib). Presentation of promote-safety
  comes from `@pg-worktrees/core/promote-presentation`; do **not** re-derive it here.
- Bundled Postgres client binaries live under `resources/pg/<arch>/<major>/` (vendored by
  `scripts/vendor-pg-binaries.mjs`; `action-service` probes the server version and the
  runner picks the matching major via `pg-major.ts`), so no Docker is required.

### The four database roles (all on one local Postgres server)

| Role | Name pattern | Purpose |
|---|---|---|
| base | `app_development` | Authoritative live dev DB; source of truth for data. |
| snapshot | `app_snapshot` | Idle point-in-time copy of base; exists only to be cloned. |
| worktree | `app_dev_<branch-slug>` | Per-worktree clone (`CREATE DATABASE … TEMPLATE snapshot`). |
| backup | `app_development_bak_<timestamp>` | Safety copy of base, taken automatically before a promote. |

Worktree DBs clone from the **snapshot**, not base, because `CREATE … TEMPLATE` requires the
template to have zero active connections and the dev server is always connected to base.

## Conventions and invariants

- **Never guess database names or reimplement migration logic in the app.** Import from
  `@pg-worktrees/core`. This is the single most important rule.
- **Promote is guarded identically in the CLI and the app** via `assessMigrationStatus`: it is
  refused when the worktree DB has migrations not on the main checkout (`ahead`), is missing
  migrations main has (`behind`), or has on-disk-but-unapplied migrations (`pending`).
  Promote-safety is compared against the **primary worktree**, not the process's cwd.
- **DB names are string-interpolated into SQL**, so every name must pass `assertSafeIdentifier`
  / originate from `slugifyBranch`, and destructive ops must refuse the base/snapshot names.
  Preserve these guards when touching `worktree-db.ts` or `worktree-ops.ts`.
- **Provenance is stored in the databases themselves** as a JSON `COMMENT ON DATABASE`
  (read via `shobj_description`) — there is no datastore and no migrations for the tool itself.
- **The managed repo can differ from where the tool runs**: `WORKTREE_REPO_DIR` / `--repo`
  selects it, the connection comes from `DATABASE_URL`, and the target worktree is addressed
  by `--worktree <path>` (worktrees may live outside the repo, e.g. under `~/.cursor/worktrees`).
- **The desktop app runs locally only.** IPC handlers in `src/main` have no auth (they trust
  the local renderer); the renderer reaches them exclusively through the `window.api` bridge
  defined in `src/shared/api.ts` + `src/preload`. Keep IPC sinks that touch the shell/FS
  constrained (e.g. `openExternal` is http(s)-only, reveal opens directories only).
- Tooling: **Biome** (via `ultracite`) for lint/format — 2-space indent, line width 140,
  double quotes, semicolons. **Vitest** for tests.

## Commit conventions

Commits on `main` are the release contract: **release-please parses every commit subject**
to derive the next version + `CHANGELOG.md`, and a lefthook `commit-msg` hook runs
**commitlint** (`@commitlint/config-conventional`) so a non-conforming subject can't land.
Follow these when committing:

- **Subject is Conventional Commits**: `type(scope): description` — lowercase type,
  lowercase description, imperative mood, no trailing period, ≤ ~72 chars. Body (the *why*)
  after a blank line; footers (`BREAKING CHANGE:`, `Refs:`) last.
- **Choose the type by user impact, not by which files changed.** Releasing + shown in the
  changelog: `feat` (minor bump), `fix`/`perf`/`revert`/`deps` (patch). Housekeeping — **no
  release, hidden from the changelog**: `docs`, `style`, `refactor`, `test`, `build`, `ci`,
  `chore`. Never bury a user-facing change under `chore`/`refactor` — it ships invisibly.
- **Breaking changes**: add `!` after the type (`feat!:`) **and** a `BREAKING CHANGE: <what
  broke + migration>` footer. ⚠️ We're pre-1.0 with default bump rules, so a breaking commit
  jumps straight to `1.0.0` — **flag it and confirm with the user before committing `!`.**
- **One logical change per commit** — the subject becomes a changelog line, so it must stand
  alone (no "wip", "address review", or feature+refactor bundled together).
- **Scope is cosmetic here** (single package): use `desktop`/`core`/`ui`/`release`/`deps` for
  changelog grouping; it does not affect the version or tag.
- Force a specific version with a `Release-As: X.Y.Z` footer. Bypass the hook only when truly
  necessary with `git commit --no-verify`.

## Desktop renderer UI conventions

The design system is **shadcn/ui on Base UI** (style `base-nova`) living in
`packages/ui` (`@pg-worktrees/ui`): shadcn-managed components + the CSS-variable token
sheet (`packages/ui/src/styles/globals.css`) + `cn`. A handful of app-specific composites
stay in `apps/desktop/src/renderer/src/components/ui/` (`ConfirmDialog`, `Form*` RHF
adapters, `useToast` shim, `Page`, `SectionHeader`, `SettingsLayout`, `StepIndicator`).

1. **Primitives first, from `@pg-worktrees/ui/components/*`.** Never hand-roll a control
   that exists there: `Button`, `Badge`, `Card`, `Input`/`InputGroup`, `Field`
   (`labeled-field`), `Checkbox`/`CheckboxField`, `Select` (`select-simple` wrapper or the
   compositional `select` parts), `Switch`, `SegmentedControl` (on ToggleGroup), `Notice`
   (on Alert), `EmptyState` (on Empty), `Tooltip`, `Collapsible`, `DropdownMenu`,
   `AlertDialog`, Sonner `Toaster`/`toast`. App-side: `ConfirmDialog`, `useToast` (action
   outcomes fire automatically via `use-action-runner` + `shared/action-outcome`).
2. **Add/upgrade shadcn components via the CLI, never by hand**:
   `pnpm dlx shadcn@latest add <name> -c packages/ui`, then
   `pnpm --filter=@pg-worktrees/ui format`. Manage upstream drift with `add --diff`.
   **Never run `add --overwrite` or `eject` blindly** — `button`, `badge`, `card`,
   `alert`, `tooltip`, `collapsible`, `sonner`, `input` carry app customizations marked
   by header comments (re-apply them after any overwrite).
3. **`className` on a primitive stays layout-only by convention** (`flex-1`, `w-full`,
   `mt-2`); visual variation goes through props (`variant` / `tone` / `padding` / `size` /
   `mono`). `cn` is now `tailwind-merge`, so consumer classes *can* override primitive
   visuals — that power is for the wrappers in `packages/ui`, not feature code.
4. **Token rules** (all defined in `packages/ui/src/styles/globals.css`; raw `:root`
   vars, `--color-*` is `@theme inline` and not emitted). Surfaces: `bg-card` page card,
   `bg-surface-2` nested/inset, `bg-surface-3` hover/active (== `bg-muted`/`bg-accent`).
   Lines: `border-border`, stronger `border-border-strong` (== `--input`). Text:
   `text-foreground` / `text-muted-foreground` / `text-faint`. Focus is always neutral
   (`ring`/`border-ring`); green/amber/red are status tones — never use them for focus.
   JS-consumed colors (React Flow, prism) must reference raw vars (`var(--ring)`,
   `var(--amber)`), never `--color-*`. Radii derive from `--radius: 0.45rem`:
   `rounded-2xl` screen shells, `rounded-xl` page cards + dialogs, `rounded-lg`
   inset/nested cards + segmented shells + controls (shadcn default), `rounded-md` small
   inner elements.
5. **Dark-only.** The preset's dark values live in `:root`; `<html class="dark">` exists
   solely so shadcn's baked-in `dark:` utilities stay on their dark branch — do not add a
   light theme or remove the class.
6. **Button divergences from stock shadcn**: bare `<Button>` is the filled green primary;
   `destructive` is restyled soft (soft red bg + toned text); a `snapshot` variant (amber
   fill) exists for base/snapshot overwrites; `square` maps text sizes onto icon sizes.
7. **`Tone`/`TONES`/`DOT_TONES` live in `@pg-worktrees/ui/components/badge`** (`Tone` must
   stay exactly `"amber"|"green"|"muted"|"purple"|"red"` — core's `StatusTone` is a subset);
   use `Notice` for red/amber/green callout blocks instead of hand-built combos.
8. **Destructive or irreversible actions confirm via `ConfirmDialog`** (tone
   `destructive` = red for data loss, `snapshot` = amber for base/snapshot overwrites; use
   `typeToConfirm` for the highest-stakes ones). No inline arm/confirm boxes. Compose the
   `alert-dialog` parts directly only when ConfirmDialog can't express the flow.
9. **`Tooltip` is for explanatory hover content only**; truncated-text reveal keeps the
   native `title=` attribute.
10. **The gallery is the contract**: `gallery-screen.tsx` (dev-only, sidebar footer →
    "Components") must show every primitive and variant — new ones are added there in the
    same change (variant lists render from exported records like `BUTTON_VARIANT_KEYS` and
    `TONES`, so new variants appear automatically).

---

# Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.
