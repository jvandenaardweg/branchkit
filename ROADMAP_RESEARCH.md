# Database branching for local Postgres — research & feature roadmap

> Research date: 2026-07-01. Method: four parallel research streams — a codebase/UX audit
> of this repo, and web research into (1) database branching platforms, (2) the
> agent/worktree ecosystem that consumes database branches, and (3) local dev DB tooling,
> Prisma workflow pain, and fast-clone techniques. The synthesized report comes first;
> the detailed findings follow as appendices.
>
> Framing: **pg-worktrees is a database branching tool.** Postgres branches like git
> does; a git worktree/branch is just the thing a database branch is named after and
> handed to. The tool manages databases, never worktrees.

## TL;DR

Database branching is a proven, loved category — Neon, PlanetScale, Supabase, Xata, and
DBLab built businesses on exactly the verbs pg-worktrees already has (branch, reset,
promote, refresh). But every one of them is cloud- or infrastructure-locked, and the
local seat in the category is **empty**: Prisma's own docs repeatedly tell users "use a
disposable database per branch" without providing one, PlanetScale-for-Postgres shipped
branches *without* its famous diff/revert workflow, and the data-into-dev tooling around
the category was vacated (Snaplet dead 2024, Neosync archived 2025).

Two findings set the agenda:

- **pg-worktrees already owns the hardest verb.** Merge-back is the thing the entire
  industry refuses to do — Neon and Xata explicitly ("database merges would be unsafe
  and ambiguous"). The migration-drift-guarded, auto-backed-up `promote` is more
  opinionated than anything any platform ships for Postgres. The roadmap should deepen
  that moat, not chase adjacent tools.
- **The category's table stakes are instant + automatic + self-describing branches.**
  That's where the gaps are: branching takes a manual click and a pg_dump-scale wait,
  the branch doesn't announce itself to the app that should use it, staleness is
  invisible, and dead branches accumulate forever.

Top five moves: **(1)** instant branches via PostgreSQL 18 copy-on-write clones,
**(2)** the database branches when the code branches — automatically, **(3)** the branch
hands itself to the app (env wiring + shadow DB), **(4)** reset-from-parent as a
first-class verb with real staleness UX, **(5)** promote you can trust: schema diff
before, one-click revert after.

## The branching canon: what every successful platform converged on

Across Neon, PlanetScale, Supabase, DBLab, and Xata, the same lifecycle shows up, and it
maps one-to-one onto pg-worktrees' verbs:

| Category verb | Cloud exemplar | pg-worktrees today |
|---|---|---|
| Branch (instant, with data) | Neon copy-on-write, sub-second at any size | `create`/`ensure` — real but pg_dump-era slow on big bases |
| Reset from parent | Neon's most-used op; DBLab `clone reset --latest` | Exists as `create` (drop + re-clone) but unnamed, unpromoted |
| Diff before acting | Neon diff-as-PR-comment, PlanetScale semantic diffs, Supabase pg-delta | Migration-name drift only; no schema diff |
| Merge back (schema only, guarded) | Nobody does it well for Postgres | **`promote` with drift guard — unique in the survey** |
| Revert the merge | PlanetScale's 30-min revert window — *the* trust-builder | Backup is taken but buried; no revert UX |
| Branch expiry/hygiene | Neon TTL + default 1-day expiry; DBLab idle GC + pins | Orphans accumulate silently |
| Staleness visibility | Neon "last data reset" panel | Nothing time- or content-based |

The lesson isn't "copy the cloud" — it's that developers already know this grammar.
Every gap above is a place where pg-worktrees has the mechanism but not the verb, the UI
moment, or the automation.

## The gaps, walked through the life of a database branch

**Birth.** Today a branch is born by a human clicking "Create from snapshot" after an
8s poll notices a new worktree — and the clone runs at pg_dump/`WAL_LOG` speed. Neither
is category-standard anymore.

**Handoff.** A database branch is useless until the app in that worktree connects to
it. Today the connection string is displayed for copying, or written to a file only on
explicit `create`. The last mile — the branch announcing itself — is manual.

**Life.** The branch drifts from its parent with no age or content signal, and Prisma's
infamous "drift detected → reset the database?" trap fires exactly when a stale branch
meets `migrate dev`. The app sees the drift coming (it already assesses it) but offers
no action — not reset framing, not "run pending migrations."

**Merge-back.** Promote is correctly guarded, but blocked states are dead ends (no
guidance, no diff to inspect), and the safety net (`_bak_`) never surfaces as an undo.

**Death.** Delete the worktree and the database branch lives on, invisible, forever.
This is about to get much worse: agent tools now garbage-collect worktrees aggressively
(Cursor keeps 25, Codex 15, Claude Code sweeps stale ones) with no teardown hooks —
orphaned branches by default.

## Ranked features

### Tier 1 — make branching instant, automatic, and self-describing

**1. Instant branches: PostgreSQL 18 copy-on-write clones.**
`CREATE DATABASE … STRATEGY = FILE_COPY` with `file_copy_method = clone` uses APFS
block-sharing on macOS: a [6 GB database branches in 212 ms instead of 67 s](https://boringsql.com/posts/instant-database-clones/),
near-zero extra disk. The preconditions — a connection-free template on one filesystem —
are *exactly* the snapshot design pg-worktrees already has. Gate on
`server_version >= 18`, fall back to today's path, badge it in the UI. This is
Neon-grade branching on a plain local server, and it makes half the features below
nearly free.

**2. The database branches when the code branches.** Remove the human from branch
creation: an opt-in per-project "auto-ensure" on the existing topology poll (a new
worktree appearing *is* the signal), plus a Docker-free CLI entry point
(`pg-worktrees ensure --worktree <path>` against the bundled binaries) so anything can
trigger branching. `ensure` is already idempotent and non-destructive — it's built for
exactly this.

**3. The branch hands itself to the app.** Write `DATABASE_URL` on every `ensure` (not
only `create`), target `.env.local`-style files so it composes with the
`.worktreeinclude` convention both Claude Code and Codex adopted, and provision a
**`shadowDatabaseUrl`** scratch DB alongside — killing the Prisma P1003/P3006
shadow-database error class outright. The strongest version of this idea is
[Neon Local](https://neon.com/docs/local/neon-local)'s stable-alias proxy (app connects
to one constant URL; the routing layer picks the branch) — worth doing later (Tier 3),
but env wiring delivers most of the value now.

**4. Reset-from-parent, named and informed.** The most-used operation on both Neon and
DBLab, and the direct answer to Prisma's reset trap — a reset costs nothing when the
branch is a 200 ms re-clone. Elevate `create` as **Reset** in the panel and tray with
Neon's exact language ("replaces data and schema with the parent's; does not merge").
Add real staleness: store a **hash of the primary checkout's `prisma/migrations` in the
snapshot's provenance COMMENT** (IntegreSQL's template-identity trick — the
infrastructure already exists) so the UI can say "snapshot predates 3 migrations"
instead of nothing, and show "last reset N days ago" per branch.

**5. Branch end-of-life.** Act on what the topology already detects: an "orphaned —
worktree gone" chip with one-click drop, a sweep action, TTL-based GC of `_bak_`
databases, sizes shown, and a visible **protected** pin (base/snapshot are refuse-listed
internally — make it a badge users can apply to any branch). Forgotten branches are
Supabase's #1 user complaint; locally they're silent disk debt.

### Tier 2 — deepen the moat: merge-back you can trust, branches agents can drive

**6. Schema diff at the moment of promote.** The single most-loved artifact in the
category, and every platform shows it exactly when you act. v1 is two
`pg_dump --schema-only` runs diffed in the promote confirmation; a pg-delta-class
semantic diff can come later. Complements the migration-name verdict with *what actually
changed*.

**7. Undo-promote.** The backup already taken before every promote becomes a visible
"Revert promote (restore from `_bak_<ts>`)" for a trust window afterwards. PlanetScale's
revert window is the feature users cite as what made schema changes "no longer scary" —
and trust is precisely what a destructive base-replacement needs.

**8. Act on drift, don't just report it.** A "Run pending migrations" button turns the
amber pill into a fix. Its big sibling — **pre-promote rehearsal**: branch the base's
snapshot to a scratch DB, apply the candidate migrations, report duration and dangerous
locks, destroy (DBLab's Migration Checker at local scale — nearly free once branches are
instant). And when a branch is `ahead`, the blocked-promote UI should offer the
documented Prisma fix (squash / `migrate diff`) as copy-paste guidance instead of a dead
end.

**9. Checkpoints: branches of branches.** "Snapshot before the risky migration, roll
back if it goes wrong" is Neon's fastest-growing usage (>80% of their databases are now
agent-created) and DBLab 4.0's `commit`. Locally it's
`CREATE DATABASE x_ckpt TEMPLATE x` — instant with PG18 — exposed in tray/CLI/MCP.

**10. An MCP server: database branches as an agent primitive.**
`ensure_db(worktreePath) → DATABASE_URL`, `reset_db`, `checkpoint`/`restore`, and — the
differentiated one — `promote_check`, so an agent *asks* whether merge-back is safe
instead of hallucinating migration state. Neon's MCP proved the pattern; no
local-Postgres equivalent exists.

**11. Seed hook at branch creation.** Supabase's model (seed once, at creation) maps
directly onto `create`/`ensure`, with per-branch overrides. Garnish, not the meal —
pg-worktrees branches *with real data*, which is what Supabase and PlanetScale users
explicitly beg for.

### Tier 3 — later, or watch

- **Masked/subsetted refresh via [Greenmask](https://github.com/GreenmaskIO/greenmask)**
  — a maintained, stateless drop-in `pg_dump` replacement (pg_restore-compatible) that
  slots into the existing `PgToolRunner` port; Xata's insight applies: mask once at the
  snapshot, every branch inherits safety. The first objection to any real-data branching
  tool is PII.
- **Scheduled snapshot refresh + keep-N retention** (DBLab's model), and
  **pgcopydb-style parallelism** for base→snapshot — the one operation PG18 can't
  accelerate, since base has live connections.
- **Stable-alias proxy mode** (the full Neon Local pattern on plain Postgres via
  PgBouncer-style alias remapping). High wow; honest caveat: routing is global per
  alias, not per-directory, so it pairs with env wiring rather than replacing it.
- **Watch: Prisma ORM 8's migration graph** (announced Mar 2026) — parallel histories,
  squashing, baselines. `assessMigrationStatus` assumes linear history; the
  ahead/behind/pending semantics will need revisiting.

### Distribution, not identity

The worktree/agent ecosystem matters to this roadmap in exactly one way: **it's where
database branches get consumed.** Every surviving orchestrator left a documented hook
where a branch should be provisioned and none provides one — Claude Code's
`WorktreeCreate`/`WorktreeRemove` hooks (the popular community hook pack
[explicitly lacks DB handling](https://github.com/tfriedel/claude-worktree-hooks)),
Conductor's [`scripts.setup`/`archive`](https://www.conductor.build/docs/reference/scripts)
(whose users hand-roll slow `createdb` + full-migrate scripts today), Cursor's
`worktrees.json`. One Docker-free CLI (feature #2) plus the MCP server (#10) covers all
of them with recipes, not product surface.

### Deliberately don't build

Port allocation and worktree lifecycle management (not this product), ZFS/DBLab-style
thin-clone infrastructure (PG18 + APFS matches it natively on the target platform), a
PGlite/`prisma dev` competitor (no real data, no extensions — different niche), and
**data merge-back** (the entire industry refuses it; the guarded, revertible,
schema-via-migrations promote is already the right answer).

---

# Appendix A — Codebase audit: the current experience (2026-07-01)

## A.1 What exists today

**Desktop app** (macOS arm64 + x64): multi-project sidebar; React Flow topology canvas
(base / snapshot / branch / backup nodes); detail panel with size, connections,
provenance, connection string, migration pills, action buttons; dashboard table;
activity log with streamed progress; menu-bar tray with status-dot icon, per-branch
migration pills, promote verdicts, and actions; notifications; electron-updater against
GitHub Releases. Actions: `create` (destructive re-clone), `ensure` (idempotent),
`drop`, `refresh` (base → snapshot via `pg_dump | pg_restore`), `backup`, `promote`
(guarded, auto-backup first), `dropBackup`. Topology polls the active project every 8s
(30s backoff when Postgres is unreachable) and detects slug collisions, detached-HEAD
worktrees, and orphaned databases.

**Config per project**: repo dir, connection string (encrypted via `safeStorage` /
Keychain), naming (base/snapshot/prefix/backup-infix), migration adapter (Prisma at a
configurable path, or none), injection mode (display-only or write file+key after
`create`). Test-connection verifies `CREATE DATABASE` privilege.

**CLI** (`packages/core/src/worktree-db.ts`): same verbs, but runs `psql`/`pg_dump`/
`pg_restore` in an ephemeral `postgres:16` Docker container — Docker required.

## A.2 The end-to-end flow (nothing automatic)

1. `git worktree add …` (manual)
2. App's 8s poll discovers the worktree
3. Developer clicks "Create from snapshot" (manual)
4. App clones `CREATE DATABASE … TEMPLATE snapshot`, writes provenance COMMENT
5. Developer copies the connection string, or it's written to `.env` only if
   file-injection mode is configured — and only on `create`, never on `ensure` or
   reconfigure
6. Developer runs the app in the worktree (manual)

The app reads its own connection from project config only — never from worktree `.env`s.

## A.3 Friction points (confirmed in code)

1. **No automatic branch provisioning** — no git hook, file watcher, or auto-ensure;
   a human must click. (`ensure` exists and is idempotent, but is manual.)
2. **No orphan cleanup** — deleted worktrees leave their DBs in Postgres forever;
   topology sees orphans but offers no action. Deleting a project also orphans its DBs.
3. **Connection injection only fires on explicit `create`** — not on `ensure`, not on
   reconfigure; display mode requires manual copying.
4. **Drift is reported, not actionable** — no "run pending migrations"; promote-blocked
   states give no remediation guidance.
5. **No snapshot schedule or staleness signal** — refresh is manual or triggered by
   migration drift before a clone; no age/content indicator beyond drift pills.
6. **No seeding / partial / masked clones** — snapshot is always a full copy of base.
7. **Slug collisions are warned, not prevented** — creating one branch can clobber
   another's data (`findSlugCollisions`, warning in detail panel).
8. **Promote failure after backup requires manual recovery** — the backup exists but
   there's no guided restore.
9. Single-project polling: only the active project is fresh; others are stale until
   switched (by design — one poll, tray/window never diverge).
10. Detached-HEAD worktrees can't derive a DB name (create refuses; expected).

Guards verified: every DB name passes `assertSafeIdentifier`/`slugifyBranch`;
destructive ops refuse base/snapshot; promote compares against the **primary worktree**;
passwords are redacted in the activity log; injection paths are contained to the
worktree.

---

# Appendix B — Database branching platforms (the true peers)

## B.1 Neon (now Databricks; engine powers Lakebase)

- **Copy-on-write branches**: metadata pointer into parent's WAL history; zero copy,
  sub-second at any size ([docs](https://neon.com/docs/introduction/branching)).
- **Reset from parent** (`neon branches reset --parent`): destructive fast-forward to
  parent HEAD; **connection string unchanged**; UI shows a "Last data reset" staleness
  panel ([docs](https://neon.com/docs/guides/reset-from-parent)).
- **Instant restore**: pre-restore state auto-preserved as `{name}_old_{timestamp}` —
  safety is automatic, not opt-in ([docs](https://neon.com/docs/guides/branch-restore)).
- **Schema diff** at the moment of action (restore flow, PR comment via GitHub Action);
  no data diff ([docs](https://neon.com/docs/guides/schema-diff)).
- **Branch TTL/expiry + archiving + protected branches** (console defaults new branches
  to 1-day expiry; protected branches rotate credentials on children)
  ([expiration](https://neon.com/docs/guides/branch-expiration)).
- **Schema-only and anonymized branches** (mask once, then branch freely from the
  masked branch) ([anonymization](https://neon.com/docs/workflows/data-anonymization)).
- **Agents**: >80% of Neon DBs are agent-created; snapshots-as-checkpoints is the
  flagship pattern ([AI versioning](https://neon.com/docs/ai/ai-database-versioning)).
- **Merge-back: explicitly refused** ("database merges would be unsafe and ambiguous");
  schema flows back only via migrations in CI. pg-worktrees' promote guard is *more*
  opinionated than Neon's story here.
- Loved: instant branch+connect, branch-per-PR automation, one-click re-sync with stable
  connection string, safety-by-default. Complaints: no merge-back, pricing anxiety.

## B.2 PlanetScale

- **Vitess/MySQL classic workflow**: schema-only branches, Data Branching® opt-in,
  **deploy requests = database pull requests** (semantic schema diff, lint, approvals,
  online schema change), **gated deploys** (pause before cutover), **30-minute schema
  revert** that loses ~no interim writes, three-way merge conflict detection
  ([deploy requests](https://planetscale.com/docs/vitess/schema-changes/deploy-requests)).
- **Auto-copies migration-framework metadata** (Rails/Prisma bookkeeping tables) on
  deploy — direct validation of pg-worktrees' `_prisma_migrations`-aware design.
- **PlanetScale for Postgres (GA late 2025): branches WITHOUT the workflow** — no deploy
  requests, no diff, no revert, no refresh-schema; "no automated way to merge schema
  changes between PlanetScale Postgres branches"
  ([docs](https://planetscale.com/docs/postgres/branching)). The "reviewed, guarded,
  revertible promote" experience is unowned in Postgres-land.
- Loved: "every dev gets their own database," fearless schema changes, semantic diffs,
  the revert window. Most-questioned choice: schema-only branches ("can't test DDL
  without data") — pg-worktrees branches with real data.

## B.3 Supabase branching

- **Preview branch per PR** = full isolated project; migrations replayed in order, then
  **`seed.sql` runs once at creation, never again**; **no production data is copied**
  ([docs](https://supabase.com/docs/guides/deployment/branching)).
- **Branching 2.0 / branching-without-git (2026 default)**: branches as first-class
  platform objects; in-dashboard **merge requests** with a schema diff from **pg-delta**;
  merge blocked when behind production ("update branch first" — the exact gate
  pg-worktrees' `behind` verdict implements)
  ([Branching 2.0](https://supabase.com/blog/branching-2-0)).
- `supabase db reset` = recreate + replay migrations + reseed, one cheap command — the
  best-designed reset verb in the ecosystem.
- Loved: whole-environment branching, `db diff`, dashboard merge flow. Hated: **cost of
  forgotten branches (#1 complaint)**, no data in branches, seed-only-at-creation.

## B.4 Postgres.ai DBLab Engine (closest philosophical cousin)

- Thin clones via ZFS/LVM CoW; each clone a full server on its own port; "1 TiB in
  ~10s"; PG 10–18; Apache 2.0 ([repo](https://github.com/postgres-ai/database-lab-engine)).
- **4.0 (July 2025): git-like branching** — `dblab branch/switch/commit/log`;
  `commit --message` snapshots a live clone
  ([release](https://postgres.ai/blog/20250721-dblab-engine-4-0-released)).
- **`dblab clone reset --latest`** — port/credentials unchanged; `--latest` added
  because users demanded "freshest state" without knowing snapshot names.
- Snapshot cron + retention limits; `maxIdleMinutes` auto-destroys idle clones;
  **protection leases** pin clones.
- **DB Migration Checker**: runs migrations on disposable clones in CI, detects
  dangerous locks, enforces duration thresholds
  ([docs](https://postgres.ai/docs/database-lab/db-migration-checker)).
- No schema diff; no merge/promote at all — data flows strictly one way.

## B.5 Newer entrants & adjacent

- **Xata 2.0**: block-level CoW branching on vanilla Postgres;
  **anonymization by construction** (pgstream masks during replication; every branch cut
  from the already-scrubbed replica inherits safety); data never merges back
  ([post](https://xata.io/blog/xata-postgres-with-data-branching-and-pii-anonymization)).
- **Prisma Postgres / `prisma dev`**: local PGlite instances, named, parallel — but no
  real extensions and no clone-from-base-data story; different niche.
- **Prisma ORM 8 / "Prisma Next"** (Mar 2026): migration history becomes a **graph**
  (parallel histories, squash, baselines) — watch item for `assessMigrationStatus`'s
  linear-history assumption
  ([blog](https://www.prisma.io/blog/the-next-evolution-of-prisma-orm)).
- **Nile**: branching at *tenant* granularity ("branch one customer's data").
- **Aurora fast clones**: CoW, size-independent, max 15, no reset.
- **PostgreSQL 18** `STRATEGY = FILE_COPY` + `file_copy_method = clone`: APFS/XFS/ZFS
  copy-on-write; 6 GB in 212 ms vs 67 s; constraints (connection-free template, single
  filesystem, local server) exactly match this tool's snapshot design
  ([benchmark](https://boringsql.com/posts/instant-database-clones/),
  [HN 46363360](https://news.ycombinator.com/item?id=46363360), 435 points).

## B.6 Data-into-dev tools (seeding, masking, subsetting)

- **Snaplet**: dead Aug 2024; open-sourced to supabase-community; effectively frozen.
  Its UX remains the benchmark: typed config with `select`/`transform`/`subset`
  (FK-walking referential integrity); **@snaplet/copycat** (deterministic fake data —
  same input ⇒ same output) is the surviving gem
  ([announcement](https://supabase.com/blog/snaplet-is-now-open-source)).
- **Neosync**: archived Aug 2025 (acquired). Feature checklist worth keeping:
  FK/unique/circular-dep-aware anonymization, per-table `where` subsetting, 50+
  transformers.
- **pgsync (ankane)**: alive; partial sync (`pgsync products "where store_id = 1"`),
  named record-graph **groups**, masking rules in `.pgsync.yml`, localhost-only safety
  default ([repo](https://github.com/ankane/pgsync)).
- **Greenmask**: **the operational fit** — actively maintained, Apache-2.0, stateless,
  a **drop-in `pg_dump` replacement with `pg_restore`-compatible output**, deterministic
  masking + subsetting + a `validate` before/after diff. Slots into the existing
  `PgToolRunner` port as an alternate refresh engine; one extra vendored binary
  ([repo](https://github.com/GreenmaskIO/greenmask)).
- **postgresql_anonymizer**: elegant (`SECURITY LABEL` rules) but requires installing an
  extension into the user's server — friction for a tool that touches nothing.

**Market note:** Snaplet dead, Neosync archived, condenser abandoned — the "local
masked/subset snapshot" niche is genuinely vacated.

---

# Appendix C — The consumer ecosystem: where database branches get used

*Framing: these tools are not competitors — they are the environments that need a
database branch per workspace and don't provide one. This is the distribution map.*

## C.1 Market churn (2025–2026)

Terragon shut down (Feb 2026, open-sourced); Vibe Kanban's company Bloop shut down
(Apr 2026, community-maintained); Crystal deprecated → Nimbalyst. Survivors: Conductor,
Cursor 3 Agents Window, Codex app worktrees, Claude Code native worktrees, Sculptor
(containers), GitButler (anti-worktree camp). **Every survivor converged on the same
unsolved seam: per-workspace runtime state — databases above all.**

## C.2 Per-tool integration points

- **Claude Code** ([worktrees](https://code.claude.com/docs/en/worktrees),
  [hooks](https://code.claude.com/docs/en/hooks)): `claude --worktree`, subagent
  `isolation: worktree`, **`.worktreeinclude`** (auto-copy gitignored files — also
  adopted verbatim by Codex), **`WorktreeCreate`/`WorktreeRemove` hooks** (create
  replaces git's default creation; remove fires at teardown), automatic stale-worktree
  sweeping. Prior art [tfriedel/claude-worktree-hooks](https://github.com/tfriedel/claude-worktree-hooks)
  does env+deps+ports and **explicitly notes it has no database handling**.
- **Conductor** ([scripts](https://www.conductor.build/docs/reference/scripts),
  [env vars](https://www.conductor.build/docs/reference/environment-variables)):
  `.conductor/settings.toml` with setup/run/archive scripts (archive docs explicitly
  mention "removing temporary databases"); `CONDUCTOR_WORKSPACE_NAME` suggested for
  naming databases; 10 reserved ports per workspace; `run_mode = nonconcurrent` exists
  *because of* shared DB/port contention. Users today hand-roll
  `createdb` + full `db:prepare` setup scripts
  ([Rails example](https://afomera.dev/posts/2026-02-03-using-conductor-with-ruby-on-rails)) —
  an instant snapshot clone with data replaces that outright.
- **Cursor 3** ([worktrees](https://cursor.com/docs/configuration/worktrees)): up to 8
  parallel agents; `.cursor/worktrees.json` setup scripts (docs' DB example is
  "re-run migrations"); machine-scoped GC (default 25 worktrees) **with no teardown
  hook** — guaranteed orphaned DBs for anything provisioned per worktree.
- **Codex app** ([worktrees](https://developers.openai.com/codex/app/worktrees)):
  worktrees on demand, setup scripts, keeps 15, `.worktreeinclude` support.
- **Vibe Kanban**: cleanest lifecycle contract (copy-files → setup → dev-server →
  cleanup scripts) + ships its own MCP server; reviews call worktree isolation "the
  killer feature" while noting env/deps/DB remain the user's problem.
- **Sculptor (Imbue)**: container per agent; doesn't address databases — containerizing
  the app doesn't solve "all containers point at the same host Postgres."
- **GitButler**: virtual branches, one working directory — solves git hygiene, makes the
  shared-DB problem *worse* (one dev server, one DB, agents interleaved). Their
  ecosystem's best pain catalog:
  [Trigger.dev "We ditched worktrees"](https://trigger.dev/blog/parallel-agents-gitbutler) —
  verbatim: *"Agent A runs a migration. Agent B's schema is now out of sync. Or worse:
  both agents are seeding test data and trampling each other's state."*
- **CLI worktree managers** (phantom, wtp, gtr, wt-cli, workz, Worktrunk, autowt,
  VS Code git-worktree-manager, copy-env): all converge on copy-files + post-create
  commands + sometimes ports. **None provisions databases.** workz's `--isolated` even
  generates a per-worktree database *name* — then leaves provisioning to you: the exact
  boundary line.
- **Neon Local / Supabase MCP / dagger container-use**: the cloud/container answers to
  "a DB per agent" — validating the workflow, none serving local real-data Postgres.

## C.3 What devs say is still painful (synthesis)

1. **Shared local DB is the #1 runtime hazard** of parallel agents (migrations breaking
   sibling schemas, seed trampling, "one agent drops the DB while another tests").
2. **Agents treat environment failure as task failure** — a broken/contended DB burns
   tokens on debugging instead of the task; DB isolation is an *agent-productivity*
   feature.
3. Ports: solved ad hoc everywhere; not this product's problem.
4. `.env` propagation: effectively standardized (`.worktreeinclude`, copy-files).
5. Dependency install time/disk per worktree: out of scope, but sets the bar —
   **workspace-ready-in-seconds**, which snapshot-clone branches already meet.
6. **Fast reset to a known DB state is explicitly demanded** (PG18 HN thread).
7. **Migration conflicts between parallel agents** (duplicate Prisma timestamps,
   divergent histories) — pg-worktrees' drift assessment is the only tool surveyed that
   addresses this at all.
8. Review bandwidth, not agent count, is the human bottleneck — promote-safety verdicts
   belong where review happens (tray/dashboard — already true).

---

# Appendix D — Local dev DB tooling, Prisma pain, fast-clone techniques

## D.1 Prisma-specific pain (2024–2026)

- **The branch-switching reset trap is the wedge.** Prisma's own
  [troubleshooting docs](https://www.prisma.io/docs/orm/prisma-migrate/workflows/troubleshooting)
  acknowledge that switching branches leaves `_prisma_migrations` with entries that
  "disappear" on the other branch → `migrate dev` answers "reset the database," losing
  local data. Recurring issues/discussions:
  [#8079](https://github.com/prisma/prisma/issues/8079),
  [#5987](https://github.com/prisma/prisma/issues/5987),
  [#18076](https://github.com/prisma/prisma/discussions/18076).
- **Parallel in-progress branches on one shared dev DB: explicitly unsolved.**
  [#16254](https://github.com/prisma/prisma/discussions/16254) closed without a
  documented solution; the missing answer is "one database per branch."
  [#21487](https://github.com/prisma/prisma/discussions/21487) shows the sanctioned
  workaround: `db push` on a throwaway DB, then
  [squash migrations](https://www.prisma.io/docs/orm/prisma-migrate/workflows/squashing-migrations)
  before merging.
- **Shadow database friction**: P3006 ("failed to apply cleanly to the shadow
  database"), P1003/permission errors when the role can't `CREATE DATABASE`
  ([shadow DB docs](https://www.prisma.io/docs/orm/prisma-migrate/understanding-prisma-migrate/shadow-database)).
  A tool that owns the local server can provision and point the shadow DB and eliminate
  the whole error class.
- The implied wish across all of it: **a DB that's cheap to destroy** because it can be
  re-branched in a second.

## D.2 Fast clone/reset techniques

- **`CREATE DATABASE … TEMPLATE`**: the right primitive; template needs zero
  connections (satisfied by the idle-snapshot design). PG15+: `STRATEGY = WAL_LOG`
  (default) vs `FILE_COPY`.
- **PG18 `file_copy_method = clone`**: filesystem CoW (`clonefile` on APFS,
  `copy_file_range`/reflinks on XFS): **6 GB in 212 ms vs 67 s**, near-zero disk;
  silent fallback to physical copy across filesystems
  ([boringSQL](https://boringsql.com/posts/instant-database-clones/)).
- **IntegreSQL** ([repo](https://github.com/allaboutapps/integresql)): the most
  stealable design — templates keyed by a **hash over migrations/fixtures** (unchanged
  hash ⇒ reuse), warm pool of pre-created clones handed out in ~70 ms, dirty databases
  recreated in the background.
- **pgcopydb** ([repo](https://github.com/dimitri/pgcopydb)): parallel COPY without
  intermediate files, concurrent index builds — candidate engine for the base→snapshot
  refresh, the one op PG18 clones can't accelerate (base has live connections).
- **ephemeralpg / pg_tmp**: background pre-warm of the next instance + TTL-based
  auto-GC of abandoned databases ([site](https://eradman.com/ephemeralpg/)).
- **Testcontainers Postgres Snapshot/Restore** and **Rails `parallelize`**
  (`database-test-N` per worker + env-var handoff): template-clone + naming-convention
  isolation is the cross-ecosystem standard.
- Not worth pursuing here: ZFS/LVM thin-cloning (PG18+APFS equals it natively on
  macOS), pg_basebackup (whole-cluster granularity).

## D.3 Local Postgres managers (a level below this tool)

- **DBngin** / **Postgres.app**: manage *servers* (versions, ports, start/stop) — no
  cloning, no branch/migration awareness. Complementary, not competing.
- **OrbStack**: sets the macOS UX bar — instant start, menubar presence, stable DNS
  names instead of ports (`postgres.orb.local`).
- **Supabase CLI**: `db reset` (recreate + replay + seed in one command) is the reset
  verb to emulate.

## D.4 Env/connection wiring prior art

- **Per-directory env** is the dominant pattern: direnv `.envrc`, mise `[env]`, dotenvx;
  people already wire these to worktrees by hand. The pragmatic move: **write the wiring
  itself** (generate `.env.local` per branch) rather than asking users to.
- **Neon Local** ([docs](https://neon.com/docs/local/neon-local)): the
  constant-connection-string pattern — a local proxy maps a static URL to a branch, can
  mount `.git/HEAD` and follow the checked-out branch automatically. Strongest UX model
  to emulate — achievable on plain Postgres with PgBouncer/PgCat alias remapping +
  SIGHUP. Honest caveat: wire-level routing can't see the client's cwd; routing is per
  alias (global "active branch"), so it complements per-directory env files rather than
  replacing them.

---

# Key sources

- [PG18 instant clones benchmark](https://boringsql.com/posts/instant-database-clones/) · [HN 46363360](https://news.ycombinator.com/item?id=46363360)
- [Neon branching](https://neon.com/docs/introduction/branching) · [reset-from-parent](https://neon.com/docs/guides/reset-from-parent) · [schema diff](https://neon.com/docs/guides/schema-diff) · [Neon Local](https://neon.com/docs/local/neon-local) · [AI versioning](https://neon.com/docs/ai/ai-database-versioning)
- [PlanetScale deploy requests](https://planetscale.com/docs/vitess/schema-changes/deploy-requests) · [PlanetScale Postgres branching (no diff/revert)](https://planetscale.com/docs/postgres/branching)
- [Supabase branching](https://supabase.com/docs/guides/deployment/branching) · [Branching 2.0](https://supabase.com/blog/branching-2-0) · [db reset](https://supabase.com/docs/reference/cli/supabase-db-reset)
- [DBLab Engine 4.0](https://postgres.ai/blog/20250721-dblab-engine-4-0-released) · [Migration Checker](https://postgres.ai/docs/database-lab/db-migration-checker)
- [Xata CoW branching + anonymization](https://xata.io/blog/xata-postgres-with-data-branching-and-pii-anonymization) · [Prisma Next / ORM 8](https://www.prisma.io/blog/the-next-evolution-of-prisma-orm)
- [IntegreSQL](https://github.com/allaboutapps/integresql) · [pgcopydb](https://github.com/dimitri/pgcopydb) · [ephemeralpg](https://eradman.com/ephemeralpg/) · [Greenmask](https://github.com/GreenmaskIO/greenmask) · [pgsync](https://github.com/ankane/pgsync) · [copycat](https://github.com/snaplet/copycat)
- [Prisma troubleshooting (reset trap)](https://www.prisma.io/docs/orm/prisma-migrate/workflows/troubleshooting) · [#16254](https://github.com/prisma/prisma/discussions/16254) · [#21487](https://github.com/prisma/prisma/discussions/21487) · [squashing](https://www.prisma.io/docs/orm/prisma-migrate/workflows/squashing-migrations)
- [Claude Code worktrees](https://code.claude.com/docs/en/worktrees) · [hooks](https://code.claude.com/docs/en/hooks) · [tfriedel/claude-worktree-hooks](https://github.com/tfriedel/claude-worktree-hooks)
- [Conductor scripts](https://www.conductor.build/docs/reference/scripts) · [Cursor worktrees](https://cursor.com/docs/configuration/worktrees) · [Codex worktrees](https://developers.openai.com/codex/app/worktrees)
- [Trigger.dev on parallel-agent DB pain](https://trigger.dev/blog/parallel-agents-gitbutler)
