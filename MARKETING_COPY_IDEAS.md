# Marketing Copy Ideas

A reusable bank of positioning, taglines, and messaging for the (to-be-built) pg-worktrees
marketing site. Grounded in the 2026-07-08 user-voice research (see the "User-voice research"
memo). Not final copy — raw material to draw from.

> **Positioning north star:** we are a **database branching tool for local Postgres**, not a
> worktree manager. Worktrees only *name and discover* database branches. Lead every headline
> with database-branching vocabulary (base = trunk, snapshot = clone point, worktree DB =
> branch, promote = merge back).

---

## Taglines (pick / test)

- **"Neon branching for your local Postgres — free, offline, no Docker."**
- "Branch your database the way you branch your code."
- "Every branch gets its own database. Instantly. Locally."
- "Stop your AI agents from stomping each other's database."
- "Production-like data in every branch — no cloud, no PII leak, no Docker."

---

## The core problem (settled — state it, don't over-argue it)

Git worktrees isolate your **code**. They don't isolate your **database**. Every worktree still
points at the same local Postgres — so two branches (or two AI agents) running migrations at once
corrupt each other's schema, clobber each other's data, and break each other's migration history.

> Worktrees solve code isolation, not environment isolation. The shared database is the sharpest
> edge — and nothing else fixes it.

**Why now:** parallel AI coding agents (Claude Code, Cursor, Conductor, Codex) made this a daily
problem. Each agent gets its own worktree — and then they all share one database.

---

## Differentiation pitch (LEAD WITH THIS)

The problem is settled and local competitors now exist (wtdb, pgbranch, Velo). The pitch is no
longer "here's a problem" — it's **"here's why us."** Four things they don't have:

1. **Clone from an idle snapshot — not your live dev DB.**
   Instant `CREATE DATABASE … TEMPLATE` cloning requires zero active connections. Tools that clone
   your *running* dev database break the moment your dev server is connected. We clone from an idle
   snapshot, so it just works — every time. *(A correctness advantage, not a nicety.)*

2. **Migration-drift–aware promote.**
   Merging a branch's database back to base is guarded: we refuse when the branch is ahead, behind,
   or has unapplied migrations. No other local tool does this. Your base database never silently
   diverges.

3. **A real app, not a bare CLI.**
   A desktop app + menu-bar tray that shows every project, every branch, which database maps to
   which worktree, and its migration/promote status at a glance. Everyone else ships a CLI and
   leaves you guessing.

4. **Multi-project, zero-click.**
   Hooks provision a database the instant a worktree is created and wire up `.env.local`
   automatically. Works across all your projects at once.

---

## Messaging pillars

### Free, offline, local
Cloud database branching (Neon, PlanetScale, Supabase) works — but it costs money, needs a network,
and puts your dev data in someone else's cloud. Costs move when you don't expect them; branches and
per-project metering add up. pg-worktrees gives you the same instant-branch experience for the
Postgres already on your laptop. Free. Offline. Private. *(Even Neon now has an "offline mode" on
its roadmap — the local gap is real.)*

### Snapshots beat seed scripts
Hand-written seed data rots. Every `NOT NULL` migration breaks the seed file, and "nobody can run
the app locally until someone fixes it." And it's nothing like production anyway. A branch cloned
from a snapshot of your real base database is always current, always schema-valid, and never rots.

### No N copies of Postgres eating your laptop
The objection to per-branch databases is resource cost — "running four or five copies of Postgres
on a laptop is worse than sharing one." That's not how this works. One Postgres server — one
postmaster, one pool of memory — serves every branch; branches are cloned server-side from a
snapshot in seconds. Isolation without running N database servers.

### Built for parallel AI agents
Running Claude Code / Cursor / Conductor in parallel worktrees? Each agent gets its own database
branch automatically, so one agent's migration can't corrupt another's session. The missing
database layer beneath your agent orchestrator.

---

## Competitor contrast (for a comparison table / section)

| | pg-worktrees | wtdb / pgbranch | Cloud (Neon/PlanetScale) | worktree-compose |
|---|---|---|---|---|
| Runs locally, no Docker | ✅ | ✅ | ❌ (cloud) | ❌ (Docker) |
| Clones from idle snapshot (safe under active connection) | ✅ | ❌ (clones live DB) | ✅ | — |
| Real data in every branch | ✅ | ✅ | ✅ | ❌ (starts empty) |
| Migration-drift–guarded promote | ✅ | ❌ | partial | ❌ |
| Desktop app + tray | ✅ | ❌ (CLI) | ✅ | ❌ |
| Free / no per-branch cost | ✅ | ✅ | ❌ | ✅ |

---

## Objection handling

- **"Isn't a shared database fine? Conflicts are rare."** — Until two agents run migrations at once.
  And separate databases don't cost you laptop RAM here: one server, copy-on-write clones.
- **"Why not just use Neon branches?"** — If you're already on Neon, great. This is for the Postgres
  on your machine — free, offline, and private, with no bill that moves when you weren't expecting it.
- **"Can I trust real production data locally?"** — *(Once masked snapshots ship:)* base is masked once;
  every branch clone is automatically PII-safe. FK-preserving, deterministic.

---

## Social proof / evidence angles (paraphrase, don't misquote — verify before publishing)

- Developers independently designed this before we shipped it ("Digress" blog; the evergreen
  post-checkout-hook-per-branch pattern) — the concept resonates, nobody had shipped it locally.
- The pain is stated verbatim across independent 2026 blogs/guides: "worktrees isolate code, not the
  database."
- Prisma's own docs admit `migrate reset` "results in data loss"; the most-repeated complaint is
  "every time I migrate I lose my data."

---

## Hero section variants (headline + subhead + CTA)

**A — Differentiation-led (default)**
> **Branch your database like you branch your code.**
> Every git worktree gets its own Postgres database — cloned in seconds from a snapshot of your
> real dev data, wired into `.env.local` automatically, and merged back with a
> migration-drift-guarded promote.
> CTA: *Download for macOS*

**B — Agent-led**
> **Your agents branched the code. Nobody branched the database.**
> Run Claude Code, Cursor, and Conductor agents in parallel without them trampling one shared
> Postgres. Every worktree gets its own database branch — automatically.
> CTA: *Give every agent its own database*

**C — Pain-led (Prisma)**
> **Never `migrate reset` your data away again.**
> Every branch keeps its own database — its own schema, its own migration history, its own data.
> Switch branches without drift. Promote back without surprises.
> CTA: *Stop losing dev data*

**D — Category-led**
> **Database branching for local Postgres.**
> Free, offline, no Docker. The instant-branch workflow of Neon — on the Postgres already running
> on your machine.
> CTA: *Branch your first database in 60 seconds*

---

## One-liner bank (micro-copy, section headers, OG descriptions)

- "One Postgres. Many branches. Zero collisions."
- "`git worktree add` — and the database is already there."
- "Migrations collide. Branches don't."
- "The database layer your agent orchestrator forgot."
- "Code branches in milliseconds. Now your database does too."
- "Every agent gets its own sandbox."
- "Promote with a safety net."
- "Isolation without N copies of Postgres."
- "Your real dev data, on every branch."
- "Branch fearlessly. Promote safely."

---

## Elevator pitches

**10 seconds.** pg-worktrees is database branching for your local Postgres: every git worktree
gets its own database, cloned instantly from your real dev data — so parallel branches, and
parallel AI agents, never corrupt each other.

**30 seconds.** …It keeps an idle snapshot of your dev database and clones it with Postgres
template cloning — seconds, no dump/restore in the loop, no Docker. Hooks provision the database
the moment a worktree is created and write `DATABASE_URL` into `.env.local` before the first
command runs. When a branch is done, *promote* merges its database back to base — guarded by
Prisma migration-history checks, with an automatic backup taken first.

**60 seconds.** …Cloud branching (Neon, PlanetScale, Supabase) proved the workflow, but it costs
money, needs a network, and moves your dev data into someone's cloud. The local tools that exist
clone your *live* dev database — which breaks the moment your dev server holds a connection —
and none of them check migration drift before you merge a branch's schema back. pg-worktrees
clones from an idle snapshot, refuses unsafe promotes, and shows every project, branch, and
database in a desktop app and menu-bar tray. It's the missing database layer under Claude Code,
Cursor, and Conductor.

---

## "Sound familiar?" — pain wall

*(All paraphrased from real developer complaints — GitHub issues, HN, forums. Don't attribute as
literal quotes without re-verifying the source.)*

- "Every time I run `migrate dev` it wants to reset my database. I'll lose everything."
- "Drift detected — *again*. I didn't even change anything."
- "Migration failed to apply cleanly to the shadow database." *(P3006, right after switching branches)*
- "Wait — was the test user in worktree 1 or worktree 2?"
- "One agent dropped the database while the other was testing against it."
- "`.env` is gitignored, so my new worktree can't even connect."
- "We ran two agents in parallel once. Never again."

**Closer:** Every one of these has the same root cause: all your branches share one database.
pg-worktrees removes the cause, not the symptoms.

---

## Feature ↔ pain map (source for the site's feature grid)

| What you get | The pain it kills |
|---|---|
| Persistent per-branch databases | "`migrate reset` will wipe my data" |
| Per-branch shadow database (opt-in) | Prisma P3006 / shadow-DB failures after switching branches |
| Drift-guarded promote | Base silently diverging from your migration history |
| Automatic pre-promote backup | "What if the merge goes wrong?" — there's always a way back |
| Zero-click provisioning + `.env.local` injection | Worktrees born without a `DATABASE_URL` |
| Topology view + menu-bar tray | "Which database belongs to which worktree?" |
| Orphan detection & one-click sweep | Dead branch databases littering your server |
| Poll backstop behind the hooks | Editor hooks that sometimes just don't fire |

---

## How it works (3 steps)

1. **Point.** Point it at your repo and your Postgres. It finds your base dev database and keeps
   an idle snapshot of it.
2. **Branch.** Create a worktree — or let your AI agent do it. A database branch is cloned from
   the snapshot in seconds, and `DATABASE_URL` lands in the worktree's `.env.local` before you've
   opened the editor.
3. **Merge back.** *Promote* replaces base with your branch's database — refused if migration
   histories have drifted, and always preceded by an automatic timestamped backup.

**The four roles (diagram copy).** Your **base** database is the trunk — the live dev data your
server connects to. The **snapshot** is an idle copy that exists only to be cloned (Postgres
template cloning needs a source with zero connections, and your dev server never lets go of
base — that's why naive live-cloning tools break). Every worktree gets a **branch** cloned from
the snapshot. Every promote first writes a timestamped **backup** of base. All four live on the
one Postgres server you already run.

---

## Integrations section

- **Claude Code** — Native worktree hooks. `claude --worktree`, and the database is provisioned
  before the agent runs its first command.
- **Cursor** — `.cursor/worktrees.json` setup: every background agent's worktree gets its own
  database.
- **Conductor** — one line in the workspace setup script, and every workspace is born with a
  database.
- **Anything else** — the `pg-worktrees` CLI works with bare `git worktree add` and any tool that
  can run a shell command.

**Team angle:** the hook config is checked into the repo, and naming is deterministic — the CLI
and the app share one core, so two teammates on the same branch always derive the same database
name. Configure once; the whole team's worktrees get databases. *(Honest caveat: teammates need
the app installed for the CLI shim.)*

---

## Safety & trust section

- Destructive operations **refuse to touch base and snapshot — by construction**, not by convention.
- Promote **always takes a timestamped backup first**.
- Type-to-confirm on the highest-stakes actions.
- **No sidecar state:** every branch is annotated inside Postgres itself (database comments).
  Nothing to migrate, nothing left behind if you stop using it.
- **Local-only:** no account, no cloud — your data never leaves your machine. The connection
  secret is encrypted with the OS keychain (`safeStorage`).
- Signed, notarized, auto-updating macOS app.
- Bundled Postgres client tools, version-matched to your server — no Docker, no `brew install`.

---

## Audience angles (persona landing headlines)

1. **The parallel-agent developer** — "Run five agents. Keep one sane database."
2. **The Prisma developer** — "Branch switching without 'drift detected'."
3. **The long-lived-branch juggler** — "That three-week feature branch deserves its own database."
4. **The cloud-branching refugee** — "Branching you don't get billed for."

---

## FAQ copy (accurate today — recheck before publishing)

**Does it need Docker?** No. All operations run against your Postgres directly; dump/restore for
snapshot refresh uses client tools bundled with the app.

**Does it create or delete my worktrees?** Never. It manages *databases*; worktrees and branches
are only how database branches are named and discovered.

**Which ORMs?** Prisma gets the full drift-guarded promote today. Plain branching (clone / env
wiring / reset / drop) works for any stack.

**What happens when I delete a worktree?** Its database is detected as an orphan. You can sweep
orphans in one click, opt into auto-drop, or pin databases you want protected.

**Can it destroy my base database?** The dangerous operations refuse base and snapshot by name,
and promote always writes a timestamped backup of base first.

**How fast is a branch?** Seconds — Postgres template cloning, no dump/restore in the loop.
(Dump/restore happens only when you refresh the snapshot from base.)

**Where does its state live?** In Postgres itself — each managed database carries a small JSON
comment. There's no hidden datastore.

**What platforms?** macOS (Apple Silicon) today, with a menu-bar tray.

---

## Comparison-page angles (SEO plays)

- **vs Neon (local dev):** "Keep dev on your machine." No bill that moves, no network dependency,
  no dev data in the cloud. If you're on Neon in prod, fine — this is for the laptop.
- **vs wtdb / pgbranch:** respectful, technical: they clone the live dev DB (breaks under an
  active connection — template cloning needs an idle source) and have no promote/drift safety and
  no UI. We snapshot, we guard, we show you everything.
- **vs docker-compose-per-worktree:** no N containers, no port matrix, no empty databases — real
  data in every branch, one Postgres server.
- **vs "one shared DB and being careful":** careful doesn't survive two agents running migrations
  at the same time. And isolation here doesn't cost you N database servers.

---

## SEO keyword bank (actual search phrasings from the research)

`prisma drift detected` · `prisma migrate reset without losing data` · `prisma shadow database
error P3006` · `git worktree database` · `git worktree postgres migrations conflict` · `claude
code parallel agents database` · `cursor background agent database` · `postgres clone database
instantly` · `create database template postgres` · `neon branching local alternative` ·
`database per git branch` · `postgres database branching local`

---

## Content / blog post ideas (each maps to a searched pain)

1. "Git worktrees isolate your code. Your database didn't get the memo." *(category manifesto)*
2. "Prisma's 'drift detected', explained — and how a database per branch ends it"
3. "P3006: why your shadow database fails when you switch branches"
4. "Instant Postgres clones with `CREATE DATABASE … TEMPLATE` (and why the template must be idle)"
5. "Why we clone from a snapshot, not your live dev database" *(the wtdb contrast, technical)*
6. "Running five Claude Code agents against one laptop Postgres — safely"
7. "Seed scripts rot. Snapshots don't."
8. "What a safe database 'merge' looks like: drift checks, backups, refusal"
9. "The real cost of cloud database branching for local dev"
10. "We store our tool's state in your database's comments — here's why" *(provenance; HN-bait)*

---

## Launch copy

**Show HN title:** "Show HN: pg-worktrees – give every git worktree its own Postgres database"

**Show HN first-comment sketch (technical, honest):** how template cloning works and why the
source must be idle (hence the snapshot); the drift-guarded promote (refuses ahead/behind/pending
migrations, backs up base first); no Docker (bundled client binaries); provenance stored as
database comments, no sidecar store. Honest limits up front: Prisma-first for migration safety,
macOS today. HN rewards the limits being in the first comment, not discovered in the thread.

**Tweet-length variants:**
- "Your git worktrees share one Postgres. Two agents, two migration runs, one corrupted schema.
  pg-worktrees gives every worktree its own database branch — cloned from your real dev data in
  seconds. Free, offline, no Docker."
- "Neon-style database branching, but for the Postgres on your laptop. Every worktree = its own
  DB. Promote back with drift checks + automatic backup."
- "`git worktree add feature-x` → a database for feature-x already exists and .env.local already
  points at it. That's it. That's the tool."

**Product Hunt tagline:** "Database branching for local Postgres."

---

## Suggested site structure (IA)

Hero → integration logos strip (Claude Code / Cursor / Conductor / Prisma / Postgres) →
"Sound familiar?" pain wall → How it works (3 steps + four-roles diagram) → Feature grid (from
the feature↔pain map) → parallel-agents section → Safety & trust → comparison table → FAQ →
final CTA.

---

## Vocabulary (use consistently everywhere)

| Term | Meaning | Avoid saying |
|---|---|---|
| base | the trunk — your live dev database | "main database", "master" |
| snapshot | idle clone point of base | "backup" (that's different) |
| database branch | a worktree's own database | "copy", "clone DB", "worktree database" (in copy) |
| promote | merge a branch's database back to base | "deploy", "sync", "push" |
| backup | automatic pre-promote safety copy of base | — |
| orphan | a branch database whose worktree is gone | "stale DB" |
| ensure | idempotent "make sure this worktree has a database" | "create" (create implies reset) |

---

## CTA variants

- "Download for macOS"
- "Branch your first database in 60 seconds"
- "Give every agent its own database"
- "Bring branching to your Postgres"

---

## Notes for later

- **Now true (claimable):** Drizzle support — Prisma and Drizzle migration guarding both ship.
- **Not yet true — do not claim until built:** masked/anonymized snapshots, cross-ORM (Rails/
  Django) support, ephemeral per-test DB mode, PG18 copy-on-write clones ("near-zero-copy"/CoW
  language), an MCP server. Keep these out of launch copy until they ship.
- **"Free" needs a decision.** Current copy uses "free" to mean *no per-branch/cloud metering*
  vs Neon. If the app itself becomes paid, rephrase to "no per-branch cost" / "no usage bill"
  before launch.
- **Platform claims:** macOS (Apple Silicon) only. Don't imply Windows/Linux.
- **Speed claims:** say "seconds" for branch cloning; don't quote the PG18 benchmark numbers
  (212ms / 90GB→1.6GB) — those describe a feature we haven't shipped.
- Keep the "database branching, not a worktree tool" framing consistent everywhere.
- Source detail and citations live in the `user-voice-research-2026-07-08` and `roadmap-research-2026-07`
  memos.
