# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Branchkit is a **database branching tool for local Postgres** — not a worktree
manager. Every git worktree/branch gets its own database, instantly cloned from an idle
snapshot of a base database, so parallel branches never stomp each other's schema or
migration history (Prisma or Drizzle). Git worktrees/branches are only how databases are named and
discovered — the tool never creates or removes worktrees, with two deliberate exceptions:
the `claude-create` hook runs `git worktree add` (Claude Code's `WorktreeCreate` hook
replaces git's own creation), and the app's prune action runs `git worktree prune`
(which only clears records whose directories are already gone).

There are two separate products on the same shared packages:

- **The CLI** (`apps/cli`, command `branchkit`) is the main product: how people and their AI
  agents use Branchkit. It launches first, and releases and the root README are about it.
- **The desktop app** (`apps/desktop`) is a **beta**, not released yet: a multi-project
  Electron app that runs all DB operations in-process against bundled
  `pg_dump`/`pg_restore` (no Docker). It has its own CLI, `branchkit-desktop`, for its hooks.

Neither imports the other. Keep their commands, docs and releases apart: the CLI owns the
`vX.Y.Z` tags and GitHub's "latest" release; the app goes to its own `desktop-beta`
prerelease from `desktop-vX.Y.Z` tags (`release-desktop.yml`, by hand only).

## Layout

| Workspace | Purpose | Details |
|---|---|---|
| `apps/cli` | **The CLI** (`branchkit`): `init`/`new`/`use-base`/`run`/`env`/`status`/`check`/`diff`/`merge`/`config`/`tree`/`ls`/`rm`/`prune`/`reset`/`checkpoint`/`protect`/`unprotect`/`hook`/`skill`/`update`/`changelog`/`feedback`/`promote`, forks via `new --from`. Uses only core + node; never import `apps/desktop` or `packages/ui` from it | `apps/cli/CLAUDE.md`, `apps/cli/README.md` |
| `apps/desktop` | **Desktop app (beta)**: Electron app (main + preload + React 19 renderer) + its own CLI (`branchkit-desktop`) | `apps/desktop/CLAUDE.md` |
| `apps/www` | Website (TanStack Start on Cloudflare Workers), and the shop example it uses | `apps/www/README.md`, `apps/www/CLAUDE.md` |
| `packages/core` | **All** naming/migration/provisioning logic + the DB operations engine | `packages/core/CLAUDE.md` |
| `packages/node` | Electron-free Node infra (git, pg connector, pg-tools runner, adapter factory, hook templates) shared by both CLIs and the app's main process | `packages/node/CLAUDE.md` |
| `packages/ui` | Shared shadcn/Base UI design system (`@branchkit/ui`) | `.claude/rules/ui-conventions.md` |

## Commands

Node >= 24 (`nvm use` reads `.nvmrc`), pnpm workspaces + Turborepo. Run from repo root:

```bash
pnpm install
cp .env.example .env      # point DATABASE_URL at your local Postgres
pnpm desktop              # start the Electron app (electron-vite dev)

pnpm type-check           # tsc --noEmit across workspaces
pnpm lint                 # oxlint --fix across workspaces
pnpm format               # oxfmt across workspaces
pnpm test                 # vitest (core, node, cli, desktop and www), and the end-to-end tests of the CLI
```

Before you call a change done, run `pnpm test:coverage`, which has the coverage limits of CI, and `pnpm turbo run
test:e2e` when the CLI is affected. Turborepo runs only the packages that the change can affect and replays the last
passing result of the others, also when that ran in another worktree. So don't start `vitest` in one package after
another for this: that runs everything each time. `--filter=@branchkit/cli` limits it to one package. Docker has to be
running: without it the tests on a real Postgres are skipped, and that pass is replayed too. `--force` runs everything
again, after a run without Docker or when you suspect a test that only passes sometimes.

Single test (tests are co-located `*.test.ts` in `packages/core`, `packages/node`, `apps/cli`, `apps/desktop` and `apps/www`, where `*.browser.test.tsx` runs in the Chrome on your computer):

```bash
pnpm --filter=@branchkit/core exec vitest run src/worktree-naming.test.ts
pnpm --filter=@branchkit/core exec vitest run -t "assessMigrationStatus"   # by name
```

Run the CLI from source with
`pnpm --filter=@branchkit/cli exec tsx src/index.ts <cmd> --worktree <path>`. What gets released
is one program per system, with Bun and its own pg tools in it (`node apps/cli/scripts/one-file.mjs`),
and the same CLI as one file for Node (`bundle`), which must run on Node 22 (CI checks that).
Both carry the licenses of the npm packages in them, so a dependency without a license fails the build.

**Waiting for something slow**: start a command that can take longer than about 30 seconds, such as a whole test suite or a
build, in the background, and go on with work that doesn't need it. You are told when it ends, so don't look at its log in a
loop with `sleep`. The same goes for the checks of a pull request: when nothing else reports them to you, start one
`gh pr checks <number> --watch --fail-fast` in the background instead of asking again and again.

The Electron app is built/packaged from `apps/desktop` (`compile` / `dist` scripts),
not via the turbo `build` task.

The **desktop app's own CLI**, `branchkit-desktop`, lives in `apps/desktop/src/cli/`
(commander-based) and ships inside the app. It is not the `branchkit` CLI: new CLI features go
into `apps/cli`. Commands: `ensure | create | drop | promote | status | removed |
list | refresh | backup [list|drop|restore] | orphans | sweep | hook | claude-create |
claude-remove | codex-setup`. Every command takes `--json` except the agent-hook commands (`hook`,
`claude-create`, `claude-remove`, `codex-setup`), whose stdout is a fixed contract; destructive ones confirm on a TTY and take
`--yes`; dump/restore-based commands (refresh, backup, promote) need the app-bundled pg
tools, and so do `ensure`/`create` when they must first rebuild a missing or drifted
snapshot. Exit codes: 0 ok, 1 failed, 2 usage/guard refusal. Dev run:
`pnpm --filter=@branchkit/desktop exec tsx src/cli/index.ts <cmd>` — see
`apps/desktop/CLAUDE.md`. Docker is now needed only by the testcontainers integration
tests, and to build the CLI's pg tools for Linux (`apps/cli/scripts/pg-tools.sh`).

## The five database roles (all on one local Postgres server)

| Role | Name pattern | Purpose |
|---|---|---|
| base | `app_development` | Authoritative live dev DB; source of truth for data. |
| snapshot | `app_snapshot` | Idle point-in-time copy of base; exists only to be cloned. The CLI brings it up to date before every clone. |
| worktree | `app_dev_<branch-slug>` | Clone for a worktree, or for a branch in the primary checkout (`CREATE DATABASE … TEMPLATE snapshot`). |
| backup | `app_development_bak_<timestamp>` | Safety copy of base, taken automatically before a promote. |
| start | `start_app_development_<id>` | An older snapshot, kept while a branch that began with its data exists. |

Worktree DBs clone from the **snapshot**, not base, because `CREATE … TEMPLATE` requires the
template to have zero active connections and the dev server is always connected to base.

## Words in docs and on the website

The database that every copy starts from has one name per place. Don't mix them:

- **"your dev database"** in sentences, on the website, in the root README and in `docs/`. Say once that it is the
  one the main branch uses.
- **`main`** as its label in a picture, because the other databases there have the name of their branch.
- **"the base"** in the CLI, its README and its skill, which say once what that is.
- **"the shared one"** only in the question an agent asks: "a branched database, or the shared one?"

Never just "dev", which looks like a branch, or "main database", which sounds like production. The
example database is `shop_dev`, and a branch's copy `shop_dev_add_sale`. The branches and the table
of the example are in `apps/www/CLAUDE.md`: use the same ones in docs.

## The README and `docs/`

The root README is for someone who hears about Branchkit for the first time. In this order, it says what
problem it solves, how to install it, the first commands, how AI agents use it and where to read on.
Everything else has one home, and the other places link to it:

| What | Its home |
|---|---|
| What Branchkit is, installing it, the first commands | `README.md` |
| How to do one thing, with an example | a page in `docs/` |
| Every command, flag, setting and limit | `apps/cli/README.md`, with the details of `merge` in `docs/merge.md` |
| Building and releasing | `CONTRIBUTING.md` |

- **Keep the README at 500 words or less** (`wc -w README.md`), without tables, flags or terminal output:
  those are hard to read on a phone. To add something, move something else to `docs/`.
- **A new command or flag goes into `apps/cli/README.md`**, and into `docs/commands.md` when people use it
  every day. The README changes when the install, the first commands or what Branchkit is changes.
- **Write as you would explain it to a colleague.** Start with what the reader wants to do, then give the
  command, then say what happens. Use "you", short sentences and everyday words, and leave out how it
  works inside. Join sentences with a full stop or a comma where you would put a dash. Read it aloud: when
  it sounds like an advertisement or a manual, rewrite it.
- **Run every command you show**, in a throwaway repo and Postgres. Paste its real output, and leave out
  lines that don't help the reader.
- **Keep the headings of `apps/cli/README.md` that others link to.** The website, `docs/` and every released
  `install.sh` (`#uninstall`) do. Search for the anchor before you rename one.

## Conventions and invariants

- **Never guess database names or reimplement migration logic in the app.** Import from
  `@branchkit/core`. This is the single most important rule.
- **Promote is guarded identically in `branchkit`, `branchkit-desktop` and the app** via `assessMigrationStatus` (the
  `none` adapter skips the guard with a "schema safety unverified" warning): it is
  refused when the worktree DB is `ahead`, `behind`, `behind_origin` (origin's default branch —
  as last fetched — has migrations missing everywhere locally; the fix is pulling the main
  checkout), or has `pending` on-disk-but-unapplied migrations. Promote-safety is compared
  against the **primary worktree**, not the process's cwd, and while that is on a branch with its own database, against
  what is committed on the main branch. The CLI also refuses in a repo with several migration folders, since it checks
  only one; origin state is resolved best-effort
  by callers (`@branchkit/node/origin-migrations`) and its absence degrades to today's
  local-only behavior. The tool never fetches **implicitly** — origin state refreshes only via
  the per-project opt-in background fetch (configurable cadence), the manual Fetch now action, or the CLI's
  explicit `--fetch`, all through `@branchkit/node/git`'s `fetchOrigin`.
- **DB names are string-interpolated into SQL**, so every name must pass `assertSafeIdentifier`
  / originate from `slugifyBranch`, and destructive ops must refuse the base/snapshot names.
  Preserve these guards when touching `worktree-naming.ts` or `worktree-ops.ts`.
- **Provenance is stored in the databases themselves** as a JSON `COMMENT ON DATABASE`
  (read via `shobj_description`) — there is no datastore and no migrations for the tool itself.
- **The managed repo can differ from where the tool runs**: `--repo` (server commands) /
  `--worktree` selects it, the connection comes from `DATABASE_URL`, and the target worktree is addressed
  by `--worktree <path>` (worktrees may live outside the repo, e.g. under `~/.cursor/worktrees`).
- **The desktop app runs locally only.** IPC handlers in `src/main` have no auth (they trust
  the local renderer); the renderer reaches them exclusively through the `window.api` bridge.
  Keep IPC sinks that touch the shell/FS constrained (`openExternal` is http(s)-only,
  reveal opens directories only).
- Tooling: **Oxlint** for lint (`oxlint.config.mjs`, ultracite presets + repo rule
  overrides) and **oxfmt** for format (`oxfmt.config.mjs`) — 2-space indent, line width
  140, double quotes, semicolons. **Vitest** for tests.
- **Tests on the live website say who they are.** Anything you run against branchkit.dev, such as a
  page check, a speed test or an install test, has `branchkit-test` in its user agent
  (`curl -A branchkit-test …`), so that it can be left out of the visitor numbers. A browser that
  can't change its user agent is for a quick look only. How to set it: `apps/www/README.md`.
- **Keep research out of the repo.** Research notes, reports and their results go in the
  maintainer's `Branchkit` folder in Google Drive, one Google Doc per topic. Don't commit them,
  even if a skill says to save a Markdown file here, and don't paste them into issues or pull
  requests. If you can't reach that folder, give the result in your reply.
- **Follow the writing guide for every guide, blog post and comparison on the website.** Before you write
  or change one, read the Google Doc "How we write articles for Branchkit" in that same `Branchkit` folder,
  and score the draft with the checks in it. The guide is private: don't copy or summarize it in the repo,
  an issue or a pull request, and give the score only in your reply. If you can't open it, say so and stop.
  Don't guess the rules.

## Commit conventions

Commits on `main` are the release contract: **release-please parses every commit subject**
to derive the standalone CLI's next version + `CHANGELOG.md` (commits that only touch
`apps/desktop`, `apps/www` or `packages/ui` release nothing), and a lefthook `commit-msg` hook runs
**commitlint** (`@commitlint/config-conventional`) so a non-conforming subject can't land.
Follow these when committing:

- **Subject is Conventional Commits**: `type(scope): description` — lowercase type,
  lowercase description, imperative mood, no trailing period, ≤ ~72 chars. Body (the *why*)
  after a blank line; footers (`BREAKING CHANGE:`, `Refs:`) last.
- **Choose the type by user impact, not by which files changed.** Releasing + shown in the
  changelog: `feat` (minor bump), `fix`/`perf`/`revert` (patch). Housekeeping — **no
  release, hidden from the changelog**: `docs`, `style`, `refactor`, `test`, `build`, `ci`,
  `chore`, `deps` (use `fix(deps)` when users need the update). Never bury a user-facing
  change under `chore`/`refactor` — it ships invisibly.
- **Breaking changes**: add `!` after the type (`feat!:`) **and** a `BREAKING CHANGE: <what
  broke + migration>` footer. While the version is 0.x that is a minor bump, like a `feat`
  (`bump-minor-pre-major`); from `1.0.0` on it is a major one. **Flag it and confirm with the
  user before committing `!`.** Going to `1.0.0` is a separate decision, made with `Release-As`.
- **One logical change per commit** — the subject becomes a changelog line, so it must stand
  alone (no "wip", "address review", or feature+refactor bundled together).
- **Scope is cosmetic here** (single package): use `cli`/`desktop`/`core`/`ui`/`release`/`deps` for
  changelog grouping; it does not affect the version or tag.
- Force a specific version with a `Release-As: X.Y.Z` footer. Bypass the hook only when truly
  necessary with `git commit --no-verify`.

Claude reviews each new pull request once. When you fix a problem it found, resolve that comment's thread:
nothing else marks it as fixed.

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
