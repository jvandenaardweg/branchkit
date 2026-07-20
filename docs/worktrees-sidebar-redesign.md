# Worktrees sidebar redesign

Status: **agreed design, not yet implemented** · Branch: `claude/worktrees-sidebar-redesign-62zoti`

Replace the bottom worktrees table (and the narrow right-hand detail rail) with a
Conductor-style sidebar: worktree rows grouped under their project, and a full-width
detail pane under an always-visible topology canvas. Inspired by conductor.build's
sidebar; adapted to Branchkit's model (databases per worktree, git as the source of
truth).

## Decisions

Outcome of the design conversation (2026-07-20):

| Question | Decision |
|---|---|
| What does a project's sidebar section list? | **Worktrees only.** Base, snapshot, and orphans are not sidebar rows — they live in the main pane (project overview + canvas nodes). |
| Main-pane layout on worktree click | **Layout B**: canvas always visible on top; the selected item's detail fills the full width below the resizable seam (the space the table vacates). |
| Fate of the React Flow canvas | **Stays central** — permanently on screen above the detail pane. |
| Sidebar liveness across projects | **Active project live, others collapsed.** Expanding another project switches the active project (and thus the single topology poll). No multi-project polling. |
| Worktree row, second line | **Git-style stats**: ahead/behind + uncommitted count (e.g. `↑2 ↓1 · 3 changed`). DB state is carried by the row's status dot only; promote/migration verdicts live in the detail pane. |
| Detail pane with no selection | **Project overview**: base + snapshot cards, orphans list, provisioning hint. This is the new home for everything the sidebar no longer lists. |
| Activity log | **Unchanged** — global collapsible strip at the bottom of the main pane. |
| Schema/data diff ("View changes") | **Tabs inside the detail pane** (Overview · Schema changes · Data changes) — no longer a full-screen route, the canvas stays visible while reviewing. |
| Quick-switch shortcuts | **Yes**: ⌘1–⌘9 (Ctrl+1–9 off-mac) for the first nine rows of the active project, shown right-aligned on the row. |
| Row ordering | **Last commit, newest first** — matches the tray menu and the table's default sort. |

## Layout

```
┌─────────────────┬─────────────────────────────────────────────────────┐
│ (traffic lights)│  my-app ▸ feature-x        Fetch · Prune · Refresh  │
│                 ├─────────────────────────────────────────────────────┤
│ ▾ ▣ my-app      │                                                     │
│   ● feature-x ⌘1│   [base] ──▶ [snapshot] ──▶ [feat-x] [bug-y] …      │
│     ↑2 ↓1 · 3±  │              · React Flow canvas ·                  │
│   ● bugfix-y  ⌘2│        (selection synced with sidebar)              │
│     ↑1 · clean  ├━━━━━━━━━━━━━━━━━ resizable seam ━━━━━━━━━━━━━━━━━━━━┤
│   ○ chore-z   ⌘3│  Overview · Schema changes · Data changes           │
│     clean       │ ─────────────────────────────────────────────────── │
│                 │  feature-x · app_dev_feature_x   [Promote] [More ▾] │
│ ▸ ▣ other-proj  │  migrations in sync · ● ready to promote · 213 MB   │
│ ▸ ▣ another     │                                                     │
│                 │  ┌ Migrations ──────────┐  ┌ Backups (2) ────────┐  │
│                 │  │ …                    │  │ …                   │  │
│                 │  └──────────────────────┘  └─────────────────────┘  │
│─────────────────├─────────────────────────────────────────────────────┤
│ + Add project   │ ▸ Activity log (global strip, collapsible)          │
│ ⚙ Settings      │                                                     │
└─────────────────┴─────────────────────────────────────────────────────┘
```

Alternatives considered and rejected: keeping the 280–560px right detail rail (keeps
the width starvation that made the table necessary as a second view of the same data),
and Conductor's actual model of full-page worktree detail with the canvas as a
navigate-back home screen (demotes the canvas, contradicting "keep it central").

## Sidebar

- **Structure**: projects as collapsible sections (avatar + name as the section
  header), worktree rows beneath the expanded one. Footer keeps Add project /
  Settings / Components (dev). The per-project gear affordance stays on the section
  header row.
- **Only the active project is expanded.** Clicking a collapsed project's header
  switches the active project (same `projects.setActive` flow as today — poll, tray,
  and git watcher follow). Collapsed sections render no rows, so nothing needs
  polling for inactive projects.
- **Row anatomy** (two lines):
  - Line 1: status dot + branch name (`(detached)` fallback), truncating. Right
    edge: ⌘1–⌘9 shortcut hint for the first nine rows.
  - Line 2: git stats, muted — ahead/behind vs main (`↑2 ↓1`) and uncommitted count
    (`3 changed`), or `clean`/`in sync` when zero. Same "routine drift stays muted"
    tone rule as the old table.
  - Status dot = DB state, reusing `WorktreeStatusDot` semantics (● has DB /
    ○ no DB), with tone escalation left to the existing status-pill logic.
- **Ordering**: last commit date, newest first (ties/nulls last). Positions shift as
  work happens; that's accepted (recency beats stable ⌘-number muscle memory).
- **No creation affordance.** Conductor's "+ New workspace" has no equivalent here:
  Branchkit never creates or removes worktrees — rows are discovered from git.
  DB-level actions (ensure/create for a `no db` row) live in the detail pane.
- Sidebar rows and canvas nodes share one selection (`SelectionId`); selecting in
  either surface highlights both.

## Main pane

- **Canvas** (top): unchanged React Flow topology, permanently visible. The
  wide-and-shallow graph tolerates the letterboxed height; the resizable seam
  (persisted split fraction) lets the user rebalance.
- **Detail pane** (bottom, full width) with tabs:
  - **Overview**: what `WorktreeDetail` shows today (status/verdict, migrations,
    actions, backups, data-vs-base summary), reflowed for width — side-by-side
    cards instead of a single stacked column.
  - **Schema changes** / **Data changes**: `ReviewChangesScreen`'s views move here
    from the full-screen `/diff` route; the route (and its back button) retires.
  - Base / snapshot / orphan selections render their existing detail components in
    the same pane (no tabs where they don't apply).
  - No selection → **project overview**: base + snapshot cards (sizes, snapshot
    age, rebuild), orphans list with its actions, provisioning hint. Replaces the
    old under-table orphans section.
- **Activity log**: unchanged global strip below the detail pane.
- **Header**: breadcrumb + Fetch origin / Prune / Refresh stay as-is.

## Retired

- `DashboardTable` (the worktrees table) and its expand/collapse toggle.
- The 380px right-hand `DetailPanel` rail and its resize seam.
- The full-screen diff route (`_topology.diff.tsx`) — becomes detail-pane tabs.
- The under-table `OrphansSection` — subsumed by the project overview.

## Architecture notes

- **No main-process changes required.** The single active-project topology poll,
  tray mirroring, and `setActive` flow are untouched; the sidebar's live rows read
  the same `TopologyGraph` the canvas uses.
- The sidebar currently renders from the shell route with only `ProjectSummary[]`,
  while the graph lives inside the per-project `TopologyView`. Implementation must
  lift the active graph (or a thin `{path, branch, ahead, behind, dirtyCount,
  dbExists}` slice of it) up to the shell — either by hoisting the topology
  context or by letting the sidebar subscribe to the same `topology:update` push.
- Selection likely moves from `TopologyView` component state into the router
  (worktree in the URL), since the sidebar, canvas, and detail tabs all need it and
  deep-linking a worktree becomes meaningful. Decide during implementation.
- ⌘1–9 registered as window-level shortcuts in the renderer (not global/OS-level).

## Open questions (proposed defaults, cheap to revisit)

- **Header orphans popover** (`OrphansButton`): proposed to retire — orphans are one
  click away on the project overview. Keep if the "attention" affordance in the
  header proves missed.
- **Tab persistence**: proposed that the selected tab resets to Overview when the
  selection changes worktree.
- **Empty project** (no worktrees): the project overview doubles as the empty state,
  keeping the current `git worktree add` education copy.
