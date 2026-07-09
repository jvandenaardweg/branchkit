# CLI Unification Plan

One `pg-worktrees` CLI for humans, agents, and CI — absorbing the Docker CLI's
command surface, then retiring it.

## Decisions (agreed 2026-07-09)

| Question | Decision |
|---|---|
| Scope | Unify into **one CLI**: the app-shipped standalone `pg-worktrees` (`apps/desktop/src/cli/`) grows the full command surface; the Docker CLI (`packages/core/src/worktree-db.ts` + root `pnpm worktree:db:*` scripts) is **retired** once parity lands. |
| Audience | All three: humans in a terminal, agents/hooks (Claude, Cursor, Conductor), and scripts/CI. |
| Focus | More commands, output polish, discoverability & help. |
| pg binaries | **App bundle only.** Template-clone commands work app-free via node-postgres; dump/restore commands (`refresh`, `backup`, `backup restore`, `promote`) require the app's bundled binaries and fail with a clear, actionable message otherwise. |
| Distribution | App-shipped only for now (installed via Settings → "Install command-line tool"). npm publishing is out of scope. |
| Dependencies | Full CLI framework is acceptable. |

## Why this is cheap: the engine already exists

`@pg-worktrees/core/worktree-ops` already implements every Docker CLI command
in-process (no Docker), behind the injected `PgConnector`/`PgToolRunner` ports the
standalone CLI already wires up in `src/cli/context.ts`:

| Docker CLI command | In-process equivalent (worktree-ops) |
|---|---|
| `refresh` | `refreshSnapshot` |
| `backup` | `backupBase` |
| `drop-backup <name>` | `dropBackupDb` |
| `restore-backup <name>` | `restoreBackupDb` (+ `backupBehindMain` warning) |
| `create` | `createWorktreeDb` / `provisionWorktreeDb` (destructive) |
| `ensure` | `provisionWorktreeDb` (already shipped) |
| `drop` | `dropWorktreeDb` |
| `promote` | `promoteWorktreeDb` (assessMigrationStatus-guarded) |
| `list` | `listWorktreeDbs` / `listManagedDbs` |
| `orphans` | `findOrphanDbNames` over git worktree branches |
| `sweep` | `sweepOrphanDbs` |

So unification is a **CLI-surface project**: command routing, help, flags, output,
confirmation UX — not an engine port. All guards (promote-safety against the
primary worktree, pin/provenance refusals, base/snapshot name refusals) come along
for free because they live in core.

## Framework and libraries

- **commander** for command tree, flag parsing, auto-generated `--help` per
  command, `--version`, and "unknown command → did you mean" suggestions.
  Battle-tested, small, bundles cleanly into the existing esbuild `.cjs`.
- **picocolors** for color (respects `NO_COLOR`, auto-disables when not a TTY).
- **@clack/prompts** for the destructive-op confirmation prompt and spinners on
  long dump/restore operations (TTY only; never rendered when piped).

All three are dependencies of the desktop workspace only and get bundled into
`resources/cli/pg-worktrees.cjs` — the shipped artifact stays a single file.

## Command surface (target)

Verbs stay flat and match existing muscle memory from both CLIs. Every command
gets `-h/--help`; the root gets `--version` (injected at build time via esbuild
`define` from the app's package.json version).

```
pg-worktrees
  ensure   [--worktree <path>]                Provision this worktree's DB (idempotent) + inject env  [exists]
  create   [--worktree <path>] [--yes]        Drop + re-clone from snapshot (destructive)             [new]
  drop     [--worktree <path>] [--yes]        Drop this worktree's DB (pin-guarded)                   [new]
  promote  [--worktree <path>] [--yes]        Replace base + snapshot with this branch's DB           [new]
  removed  --worktree <path> [--repo <dir>]   Handle a removed worktree per project policy            [exists]
  list     [--repo <dir>]                     Worktree DBs with provenance (table; --json)            [exists, polished]
  status   [--worktree <path>]                DB + migration drift for one worktree (ahead/behind/pending) [new]
  refresh                                     Rebuild snapshot from base (needs app pg binaries)      [new]
  backup                                      Back up base to a timestamped DB (needs app pg binaries)[new]
  backup list                                 List backup DBs with timestamps                          [new]
  backup drop <name>                          Drop a backup (refuses non-backup names)                [new]
  backup restore <name> [--yes]               Restore a backup over base + snapshot                   [new]
  orphans                                     List worktree DBs whose worktree/branch is gone         [new]
  sweep    [--yes]                            Drop all orphans (protected skipped)                    [new]
  hook     <claude|cursor|conductor>          Print hook config snippet                               [exists]
  claude-create / claude-remove               Claude Code worktree hook bodies (stdin JSON)           [exists, hidden from help's main listing → grouped under "hook internals"]
```

Global flags on every command: `--url <postgres://…>`, `--repo <dir>`,
`--json`, `--no-color`, `-h/--help`. Commands that target a worktree default to
the **current directory's** worktree (like the Docker CLI) so a human can `cd`
into a worktree and type `pg-worktrees promote`; `--worktree <path>` overrides
(agents/hooks keep passing it explicitly). An optional positional `[name]`
override (Docker CLI parity) is supported on `create|drop|promote|status` for
detached-HEAD/collision cases.

Deliberately **not** included: `protect`/`unprotect` (pinning stays an app
gesture — the CLI honors pins but doesn't flip them), `purge` (app-only nuclear
option). Can be revisited later.

## Interaction conventions

These four rules make the same binary serve all three audiences:

1. **stdout is data, stderr is narration.** Preserved from today: hook output
   (e.g. `claude-create`'s worktree path) and `--json` payloads are the only
   things on stdout. Progress, notes, and warnings go to stderr.
2. **`--json` on every read/write command**, emitting one stable, documented
   object (the `ProvisionOutcome` pattern `ensure` already has). Agents and CI
   never parse human tables.
3. **Destructive commands confirm on a TTY, require `--yes` off it.** Same
   contract as the Docker CLI's `confirmDestructive`, now with a clack prompt
   that restates exactly what will be overwritten/dropped. Non-TTY without
   `--yes` exits 2 with a one-line instruction.
4. **Exit codes:** `0` success, `1` operation failed, `2` usage/refused
   (missing `--yes`, guard refusal like promote-unsafe or pinned). Guards
   print *what to do next* ("merge first", "run migrations", "unpin in the
   app"), not just what was refused.

### Output polish

- `list`: aligned columns — name, branch (when resolvable), cloned-at age,
  tags (`protected`, `shadow of X`, `worktree removed`) with subtle color;
  plain single-column output preserved when piped (no TTY).
- Long ops (`refresh`, `backup`, `promote`, `backup restore`): clack spinner on
  TTY fed by the existing `onEvent` stream; raw `[phase] message` lines on
  stderr when piped (today's `stderrEvents` behavior).
- Errors: single `pg-worktrees: <message>` line, red on TTY, followed by an
  indented "try: …" hint when we have one.

### Progress display (agreed 2026-07-09)

Multi-step commands show a **live checklist** driven by structured events;
dump/restore phases additionally show an **estimated percentage**.

- **Structured step events in core.** `WorktreeOpEvent` (pg-ports.ts) grows
  step lifecycle variants alongside the existing `start|log|error|exit`:
  `{type: "step:start" | "step:done", step: <stable id>, data: <label>}`, and a
  `{type: "progress", step, bytes, totalBytes}` variant for dump/restore.
  `worktree-ops` emits them around each phase (promote: backup base → replace
  base → refresh snapshot → stamp provenance; restore likewise; ensure/create:
  sync snapshot → clone → inject env → shadow/migrations). Existing `log`
  events keep flowing for detail lines, so current consumers (the app) are
  unaffected until they opt in — and the app can later render the exact same
  step narrative as the CLI.
- **CLI rendering, TTY:** commands with a known step list render it upfront
  (pending ○ / running ◆ + spinner / done ◇), advancing on step events; detail
  `log` lines render dimmed under the active step. Single-phase long ops
  (`refresh`, `backup`) render one spinner. Built on clack primitives (already
  a dependency for prompts); `listr2` is the fallback if nested/concurrent
  rendering outgrows clack.
- **CLI rendering, non-TTY (agents, CI, hooks):** no spinners or cursor
  control — each step event prints one plain stderr line
  (`[2/4] replacing base with app_dev_foo…`), preserving today's
  pipe-safe behavior. `--json` still emits a single final object on stdout.
- **Byte-based percentage (included now):** `pg-tool-runner` owns the
  `pg_dump | pg_restore` pipe, so it counts bytes flowing through and pairs
  them with `pg_database_size()` of the source (queried up front; a fair
  estimate given `--compress=0`). Emitted as throttled `progress` events →
  rendered as `⠋ replacing base… 312 MB / ~1.1 GB (28%)` on TTY, and as
  occasional plain lines (every ~10%) off TTY.

### Missing pg binaries (app-bundle-only decision)

`refresh`, `backup`, `backup restore`, and `promote` need `pg_dump`/`pg_restore`
from the app bundle (`pg-root.ts`). When the root doesn't exist, fail up front —
before any drop/clone — with:

```
pg-worktrees: promote needs the app's bundled Postgres tools, which weren't found
  try: install the pg-worktrees app and re-run "Install command-line tool" in Settings
       (or set PG_WORKTREES_PG_DIR to a directory containing pg_dump/pg_restore)
```

`ensure`/`create`/`drop`/`sweep`/`list`/`status` keep working app-free (pure
node-postgres + `CREATE DATABASE … TEMPLATE`).

## Retiring the Docker CLI

1. **Parity first**: land the unified CLI, keep `worktree-db.ts` untouched.
2. **Extract, don't rewrite, its tests**: the pure logic it hosts
   (`resolveName` semantics, promote-safety messages) is already in core; the
   Docker-specific plumbing (helper container, `docker exec` argv) dies with it.
3. **Retire**: delete `worktree-db.ts` + its `worktree:db:*` scripts from
   `packages/core/package.json` and the root `package.json`; update `CLAUDE.md`,
   `README.md`, and `packages/core/CLAUDE.md`. Docker remains a dependency only
   of the testcontainers integration tests.
4. Commit typing: the new commands ship as `feat(desktop)`. The script removal
   is technically breaking for anyone scripting `pnpm worktree:db:*` — but
   pre-1.0 a `!` jumps to 1.0.0, so the removal lands as a plain
   `refactor(core)` with a prominent CHANGELOG-adjacent note in the README,
   **unless** the user prefers to flag it (confirm before committing `!`).

## Phases

1. **Skeleton** — commander root with existing six commands ported 1:1
   (behavior-identical; snapshot the help text in tests). `--version`, per-command
   `--help`, exit-code contract. → verify: existing `commands.test.ts` green,
   hook stdout byte-identical.
2. **New commands** — `create`, `drop`, `promote`, `refresh`, `backup` (+
   `list|drop|restore`), `orphans`, `sweep`, `status`, wired to `worktree-ops`
   through the existing `buildCliContext`. Confirmation + `--yes` + guard
   messages. → verify: new tests against `FakePg`-backed context per the
   existing pattern (real core ops, fake process boundaries).
3. **Progress events** — structured `step:*`/`progress` events in core
   (`pg-ports.ts`, `worktree-ops.ts`, `worktree-provision.ts`) and byte counting
   in `pg-tool-runner.ts`. → verify: core unit tests assert the step sequence per
   op; existing app event consumers unaffected (type-check + app tests green).
4. **Polish** — colors, `list` table, checklist/spinner rendering, `--json`
   everywhere, TTY/pipe divergence. → verify: `--json` snapshots;
   `NO_COLOR`/pipe output snapshots including non-TTY step lines.
5. **Retirement** — delete Docker CLI + scripts, docs sweep. → verify:
   `pnpm type-check && pnpm test` across workspaces; grep for `worktree:db:` returns
   only CHANGELOG/history.

Later / explicitly deferred: npm distribution, cross-platform
`cliProjectsPath()` (currently macOS-only — worth fixing opportunistically when
touching `config.ts`, but not a goal of this effort), `protect`/`purge`
commands, host-PATH/Docker pg-binary fallbacks.

## As built (2026-07-09)

Implemented on this branch with a few deliberate deltas from the plan above:

- **No @clack/prompts.** The confirmation prompt (readline y/N) and the progress
  renderer are hand-rolled in `src/cli/output.ts` — clack's TTY internals resisted
  the 95% unit-coverage bar, and the needed surface was ~100 lines. commander +
  picocolors landed as planned.
- **The checklist reveals itself** (done steps settle as ✓ lines, the active step
  animates on the last line) instead of pre-rendering pending ○ entries — no
  cursor-up redraws, robust in any terminal, and no per-command step manifest to
  keep in sync. Piped output prints `==> label` step lines (unnumbered — steps
  stream from core, so totals aren't known up front) with decimated progress.
- **`backup restore` needs no pg tools** — it is TEMPLATE-clone only; the gate
  applies to `refresh`, `backup`, and `promote` exactly.
- **Structured events shipped as planned**: `step:start`/`step:done`/`progress`
  in core (`pg-ports.ts`), byte counting in `pg-tool-runner.ts` (progress against
  `pg_database_size`), and the app's `ActionEvent` is now a type-only re-export of
  the core event, so the app can adopt the same checklist rendering later.
- **Docker CLI retired** (`worktree-db.ts`, `fake-shell.ts`, all `worktree:db:*`
  scripts, and their dotenv/tsx dev-deps) once the unified CLI reached parity.
