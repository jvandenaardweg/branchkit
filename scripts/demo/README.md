# Demo environment for product screenshots

Fictional projects + a throwaway Postgres cluster so screenshots and videos never
show internal work. Everything lives under `~/Demo` (override with
`BRANCHKIT_DEMO_ROOT`) and a dedicated cluster on **port 5433**; the app runs with
`BRANCHKIT_USER_DATA` pointing into the demo dir, so its config, cli-projects.json,
and single-instance lock are fully separate from your real install — the demo app
and your daily app can run at the same time.

Prereqs: Homebrew Postgres (`initdb`/`psql` on PATH, v16+), `pnpm install` done.

## Quickstart

```bash
node scripts/demo/demo-env.mjs up     # cluster + 5 repos + staged databases (~1 min)
node scripts/demo/demo-env.mjs app    # opens fully loaded: 5 projects seeded, Helpdeck active
```

No clicking through the wizard: `app` writes a seed file and launches with
`BRANCHKIT_SEED_PROJECTS`, so the app adds the five projects itself on first boot
(through the exact wizard code path — detection, validation, encryption). Seeded:
**Shopyard, Chartstack, Billport, Bookslot**, and **Helpdeck** (the hero, active) —
repos under `~/Demo/<name>`, databases `<name>_development` on `localhost:5433`.
Seeding only ever runs against an empty store, so relaunches never duplicate.

For the onboarding/wizard screenshots: `node scripts/demo/demo-env.mjs app fresh`
launches a separate, empty, unseeded instance.

The four shell projects only fill the sidebar; every feature is showcased on Helpdeck.

## What Helpdeck is staged with

A fictional team-inbox SaaS (Prisma, seeded support conversations) with four
worktrees, one per migration state, plus everything around them:

| Situation | Where it shows |
|---|---|
| `feature/message-threading` — **in sync**, promotable | green pill; healthy promote pane |
| `feature/read-receipts` — **ahead** (1 not on main) | red pill; promote refused |
| `fix/attachment-scanning` — **1 pending** + dirty file | amber pill; promote refused |
| `chore/drop-legacy-tags` — **behind** (1 missing) | red pill; promote refused |
| Snapshot drift (base 1 migration ahead of snapshot) | drift notice + Refresh flow |
| Data diff on message-threading (+4 rows, 2 changes, 1 removal) | Review changes screen |
| 2 backups (from fictional earlier promotes) | Backups section + restore dialog |
| 2 orphans (`dark_mode_spike`, `billing_rework` w/ removed worktree) | Orphans view + Sweep |
| Provenance (clonedFrom/clonedAt, promotedFrom on base) | node detail panes |
| Fictional commit authors/dates on every branch | worktree cards |

## Toggleable situations

```bash
node scripts/demo/demo-env.mjs stage origin-drift     # "Pull main" banner + behind-origin pills (fetch already run)
node scripts/demo/demo-env.mjs unstage origin-drift
node scripts/demo/demo-env.mjs stage slug-collision   # two branches → same database name warning
node scripts/demo/demo-env.mjs unstage slug-collision
node scripts/demo/demo-env.mjs stage outage           # stops the cluster → Postgres-unreachable banner + red tray
node scripts/demo/demo-env.mjs unstage outage
```

Other shots: the tray states come free with the above; integrations cards
(Claude/Cursor/Codex) — run the hook setup from the app against `~/Demo/helpdeck`;
the CLI demo terminal animates inside the setup wizard.

## Notes

- App actions are real: promote/refresh/drop/sweep mutate the demo databases —
  great for video, and `nuke` + `up` rebuilds the whole thing in a minute
  (dates/states are relative to "now", so a rebuild always looks fresh).
- `pg start|stop|status` controls the cluster; `info` prints paths, URLs and DBs.
- The `demo` role is a trust-auth superuser on localhost:5433 — demo cluster only.
- Everything is fictional: people/emails use `.example` domains; repos, data and
  project names have no relation to real projects.
