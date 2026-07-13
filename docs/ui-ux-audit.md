# UI/UX Audit — Branchkit Desktop

**Date:** 2026-07-12
**Method:** Five parallel audit agents, each covering one surface: app shell & navigation, onboarding & setup, topology/dashboard & detail panels, design system & accessibility, and async/destructive action UX. All findings were reviewed against `.claude/rules/ui-conventions.md` and deduplicated across agents.

**Overall assessment:** The app is well above average for this class of tool. Confirmation flows route through a single `ConfirmDialog` with tone semantics and type-to-confirm for the highest-stakes purge; status semantics are centralized in core's `promote-presentation` so canvas, table, tray, and detail panels can't drift; reduced-motion handling is exemplary; mutations are never optimistic (topology always re-polls); and the error boundary manages focus correctly. The findings below are the real gaps, ranked by severity.

---

## High severity

### H1. A failed manual backup is completely silent
`apps/desktop/src/shared/action-outcome.ts:30-32` — `case "refresh"` and `case "backup"` return `null` on `exit === 1`, so `announce()` in `use-action-runner.ts:45-50` shows nothing: no toast, no native notification. The default case's own comment says "a FAILURE must not be invisible," yet a failed "Create backup" — the thing users run *before* risky work — only leaves a truncated line in the collapsed activity log. The user can walk away believing the backup exists.
**Fix:** return failure specs for `backup` and `refresh` (e.g. `{ title: "Backup failed", body: "No backup was created." }`).

### H2. No cross-surface mutual exclusion: two dump/restore actions can run concurrently against the same databases
`apps/desktop/src/main/action-service.ts:70-99` — `runControllers` is only a cancel registry; `runProjectAction` never refuses when another run is in flight, and the IPC handler (`apps/desktop/src/main/ipc.ts:234-242`) doesn't check `isBusy()`. The tray checks `isBusy()` and the renderer checks only its *local* `busy` state, so a tray- or auto-provision-initiated run can overlap a window-initiated promote/refresh — both rewriting snapshot/base.
**Fix:** refuse (exit 1 with a clear "another action is running" error) or queue in `runProjectAction` when a conflicting run is registered.

### H3. Cold-start project load has no failure path; app can dead-end on "Loading…" forever
`apps/desktop/src/renderer/src/hooks/use-projects.ts:17-25` — `reload()` never catches: if the initial `window.api.projects.list()` rejects, `loading` stays `true` and `ProjectsProvider` (`hooks/projects-context.tsx:20-27`) renders the full-window "Loading…" empty state permanently, with no error or retry. The same unguarded call sits in the `/` route's `beforeLoad` (`routes/index.tsx:11`), where a rejection falls through to TanStack Router's unstyled default (no root `errorComponent`).
**Fix:** catch in `reload()`, expose an `error` state, render a retry card (reuse the `ErrorBoundary` card pattern); add an `errorComponent` to the root route.

### H4. `showAll` is dead — canvas and table silently disagree on worktree counts
`apps/desktop/src/renderer/src/components/topology-view.tsx:53` hardcodes `showAll: false` into context (no setter exists), while the JSDoc at :34-36 claims "the show-all toggle... survives". Result (`topology-canvas.tsx:117-120`): DB-less worktrees never render on the canvas when at least one worktree has a DB, so the canvas routinely shows fewer branches than the "Worktrees (N)" table with no explanation.
**Fix:** add `setShowAll` to context plus a "Show all worktrees" toggle in the canvas panel, or always render an aggregate "N more without databases" summary node in mixed states.

### H5. Status is encoded as color-only dots with meaning trapped in hover tooltips on non-focusable spans
`apps/desktop/src/renderer/src/components/status-pill.tsx:53-59` — `StatusDot` is a bare `<span>`; the Base UI tooltip trigger renders it as-is, so it's unreachable by keyboard and invisible to screen readers. This dot is the *only* status signal on canvas nodes (pending migrations, collation mismatch, snapshot drift — `base-node.tsx:58`) and in the table's first column (`dashboard-table.tsx:211`). The same inert-span-tooltip pattern hides `RoleBadge` explanations (:113-122) and the *why* of a blocked promote (`PromotePill`, :167-173).
**Fix:** give the span `role="img"` + `aria-label={title}` at minimum; better, render the existing `StatusToneIcon` (shape + color) instead of a plain dot on nodes. Make explanatory tooltip triggers focusable (`tabIndex={0}` + `aria-describedby`) or surface the text inline.

### H6. Form label wiring is broken in the wizard and settings — labels point at ids that exist on no element
Two related breaks in the `Field`/`SettingRow` label-association plumbing:

- `apps/desktop/src/renderer/src/components/setup-project-step.tsx:265-319` — the `Field` wrapper (`packages/ui/src/components/labeled-field.tsx:62`) publishes `controlId`/`describedBy`/`invalid` via context, but the plain `Input` (name) and `InputGroupInput` (repo, connection) never consume `useFieldControl()`. Clicking a label focuses nothing; screen readers announce unlabeled inputs; `aria-invalid`/`aria-describedby` never reach the control. Same gap in `project-form.tsx:576-585`.
- `apps/desktop/src/renderer/src/components/ui/form.tsx:117-152` — `FormSelect`/`FormSegmentedControl` never apply `useControlAria`'s `id`/`aria-describedby` (only Input/Switch do), so every settings row built on them (e.g. `project-form.tsx:678,703`) has a `<label htmlFor>` pointing at a nonexistent id; `ControlError` is also rendered without the `errorId` association.

**Fix:** spread `useFieldControl()`/`useControlAria` onto these controls (as `FormInput`/`FormPathInput` already do); let `select-simple`'s `Select` accept and forward `id`/`aria-describedby` to `SelectTrigger` (and the ToggleGroup root).

### H7. `--faint` fails WCAG AA as a text color everywhere it's used
`packages/ui/src/styles/globals.css:55` defines `--faint: oklch(0.556 0 0)` ("third text level"), but computed contrast is 4.13:1 on `--background`, 4.01 on `--card`, 3.79 on `--popover`, 3.43 on `--surface-2` — all below 4.5:1 — and it's used almost exclusively at `text-xs` (85 occurrences across 21 renderer files, plus in the design system itself).
**Fix:** raise `--faint` to ~`oklch(0.63 0 0)` (clears 4.5:1 on all four surfaces) and decouple it from `--ring`, or restrict `text-faint` to decorative/disabled text.

### H8. The wizard's CLI step cannot be skipped
`apps/desktop/src/renderer/src/components/setup-wizard.tsx:212-221` — when the shim is `not-installed`/`stale`, the only forward action is "Install & continue" (which writes to `~/.local/bin`); the hooks step gets "Skip for now" but the CLI step has no equivalent, so a user who declines the install is dead-ended (only Back).
**Fix:** add a "Skip for now" secondary button on the CLI step (the hooks step's `CliBanner` already handles the not-installed case gracefully later).

---

## Medium severity

### Destructive-action UX

- **M1. Promote isn't gated on an in-flight snapshot rebuild, though re-clone is.** `worktree-detail.tsx:559` — Promote disables on `busy !== null || !promoteAllowed` only; the re-clone confirm right below explicitly guards `!snapshotReady` (lines 266-270, acknowledging tray-initiated rebuilds are invisible to local `busy`). A promote confirmed mid-rebuild races the restore. `snapshotReady` is already a prop — pass it into `PromoteControl`.
- **M2. Promote confirmation never names the database being overwritten.** `worktree-detail.tsx:562-578` — the dialog names the *source* branch but describes the target only as "base"; drop dialogs name the exact DB in mono. Promote is the app's highest-stakes op. At minimum name the base DB in mono in the description; consider `typeToConfirm` when the data diff shows lost rows.
- **M3. Sweep confirms on a count; prune and delete-project confirm on a named preview list.** `orphans-detail.tsx:108-120` — "Drop 4 orphaned databases?" never lists which databases, while `prune-button.tsx:86-111` and `delete-project-section.tsx:106-123` render the exact list. The `sweepable` data is already in hand — render the names.
- **M4. No cancel affordance for long non-rebuild operations; busy-locked ConfirmDialog traps the user.** `use-action-runner.ts:80` exposes `cancel` but nothing wires it except snapshot rebuilds. A `backup`/`migrateBase`/`purgeProject` (potentially minutes of pg_dump) cannot be cancelled; during `purgeProject` the dialog is locked open (`confirm-dialog.tsx:82,112`) with no exit path. Add Cancel to ConfirmDialog's busy state / the ActivityLog header, wired to `runner.cancel`.
- **M5. Busy labels are keyed on action kind, not target.** `worktree-detail.tsx:559-560,259` — start a promote on worktree A, select worktree B, and B's detail shows a "promoting…" button. Track the busy request (incl. `worktreePath`) in `useActionRunner` and match on target.

### Error handling & feedback

- **M6. Protect/unprotect failures are swallowed with `.catch(() => {})`.** `topology-view.tsx:47,118` — user clicks "Protect database," the write fails silently, and a later sweep drops the database they believed was protected. Toast the error in the catch.
- **M7. Failure toasts show canned copy and drop the actual error.** `use-action-runner.ts:45-50` — `announce()` uses `spec.body` ("The drop action did not complete."), never `result.error`. Append `result.error` to the error-toast description (error toasts already get 12s).
- **M8. Auto-update and refresh-interval save failures are silent.** `app-settings.tsx:107-127` — both catch with only `console.error`; the control silently snaps back. Inconsistent with launch-at-login in the same section (`:159-163`, inline red error). Use the same inline error pattern.
- **M9. Initial-load errors on the topology screen have no retry affordance.** `topology-view.tsx:414-437` — when `graph === null` with an error, `CanvasFallback` shows only the error text; the unreachable-graph overlay (`topology-canvas.tsx:445-455`) already has a Retry button. Add the same to `CanvasFallback`.

### Window & navigation (Electron shell)

- **M10. Update banner breaks the macOS titlebar drag region.** `update-banner.tsx:79` — the banner mounts above everything in the frameless mac window (pads `pl-20` for traffic lights) but has no `app-drag`, so while an update is available the entire top strip is not draggable. Add `app-drag` (gated on `isMac`) + `app-no-drag` on its buttons, mirroring `topology-view.tsx:338-350`.
- **M11. Settings screens have no drag region right of the sidebar.** `settings-layout.tsx:34-53` — on `/settings` and `/projects/$id/edit` the only draggable area is the sidebar's narrow top strip. Add an `isMac`-gated `app-drag` strip at the top of the content pane.
- **M12. "Update available" banner is permanent and non-dismissable.** `update-banner.tsx:30` + `update-presentation.ts:50-61` — a user who declines is nagged indefinitely and loses a row of vertical space on every screen. Add a dismiss ("Later") for the current version/session; the tray already carries the same status.
- **M13. Settings screens are exit-ambiguous, and the sidebar misreports location on project-edit.** `settings-layout.tsx:34-53` — no back/close affordance; on `/projects/$id/edit` the project's sidebar row is already highlighted, so the way back is re-clicking something that looks selected. Add a close/back button (or breadcrumb: Project › Settings) to the `SettingsLayout` header.

### Wizard & forms

- **M14. Hooks step shows "Skip for now" and "Continue" that do the identical thing.** `setup-wizard.tsx:207-221` — both call `advance()`; two differently-worded buttons with identical behavior read as a choice that isn't one. Show "Skip for now" only while no tool is configured.
- **M15. Cancelling after Back leaves a silently created project behind.** `setup-wizard.tsx:71-72` + `setup-project-step.tsx:361-365` — Continue creates the project (and kicks the snapshot build) before steps 2–4; Back → Cancel exits but the project persists. Relabel the exit affordance ("Close — project saved") or offer to remove the just-created project.
- **M16. Editing the connection after Back never rebuilds the snapshot for the new base.** `setup-wizard.tsx:87-92` — the build is guarded by a boolean `buildKicked.current`, so changing the connection to a different database and re-continuing finishes with a snapshot built for the old base. Key the guard on the connection/base-DB.
- **M17. Connection URL error appears on the first keystroke.** `setup-project-step.tsx:283-284` — the Field error is computed from the live value, bypassing the form's `mode: "onTouched"`, so red shows while typing `post…`. Drive it from `formState.errors.connection`.
- **M18. Done step promises readiness the background build may not have delivered.** `setup-wizard.tsx:288-292` — the snapshot build is fire-and-forget, yet the Done copy asserts a new worktree's database "appears here, already cloned". Add a live status chip or one line ("Building the first snapshot in the background — progress shows in the menu bar").
- **M19. Wizard card top is clipped and unreachable on short windows.** `setup-wizard.tsx:168-169` — `items-center` on an `overflow-y-auto` container clips overflow above center. Drop `items-center`, put `my-auto` on the inner column.
- **M20. Connection test success/progress is visual-only.** `setup-project-step.tsx:310-314` — a bare spinner while checking, a bare green check on success; no `aria-live`. Same for settings' `TestResultBadge` (`project-form.tsx:763-782`). Add a polite live region ("Testing connection…" / "Connection OK — Postgres 16").

### Accessibility (cross-cutting)

- **M21. Resize separators have values but no names and no visible focus.** `routes/_shell.tsx:85-116`, `topology-view.tsx:191-224,247-280` — all are `role="separator"` with `tabIndex=0` and full `aria-value*` (good) but no `aria-label`, and the seam only colors on hover/drag. Add `aria-label="Resize sidebar/details panel/activity log"` + a `focus-visible` treatment; consider `aria-valuetext` (the seams report different units, percent vs px).
- **M22. Invalid/fragile table interaction semantics.** `dashboard-table.tsx:189-207` — `aria-selected` on `<tr>` in a plain `<table>` is invalid, and clickable `tabIndex={0}` rows have no accessible name announcing they open a detail panel. Either adopt `role="grid"` or move activation to a named control in the first cell.
- **M23. Every sidebar row's hover gear has the identical label "Edit project".** `project-sidebar.tsx:51` — N indistinguishable buttons; the icon also collides with the footer's app "Settings" gear. Use `aria-label={`${project.name} settings`}` and consider a distinct icon.
- **M24. SegmentedControl's keyboard focus indicator is clipped invisible.** `segmented-control.tsx:22` — `overflow-hidden` on the shell clips the item's `focus-visible:ring-[3px]` entirely. Use an inset ring on items or `has-[:focus-visible]` on the shell.
- **M25. ORM cards use toggle-button semantics for an exclusive choice.** `orm-cards.tsx:53-66` — three mutually-exclusive cards render as `aria-pressed` buttons in `role="group"`. Use `role="radiogroup"`/`radio` with `aria-checked` and roving arrow-key focus.
- **M26. Worktree node's blocking-migration indicator is a bare colored number.** `worktree-node.tsx:20` → `PromoteCount` (`status-pill.tsx:181-194`) — a lone count badge (e.g. "3") whose meaning exists only in a hover tooltip on a non-focusable badge. Include the directional glyph or "3 ahead".
- **M27. Detail-pane copy buttons are ~14px targets with no focus styling.** `detail/fields.tsx:49,75-80` — raw `<button>`s wrapping a `size-3.5` icon, zero padding, no `focus-visible` classes. Use `<Button size="icon-xs" variant="ghost">`.

### Design-system consistency

- **M28. Hand-built red/amber callouts instead of `Notice`** (ui-conventions rule 7), in three places: the Postgres-unreachable banner (`topology-view.tsx:163-167` — doubly bad: appears dynamically but has no `role="alert"`, which `Notice` would provide; the gallery even documents `Notice size="md" tone="red"` as exactly this banner), `MigrationList` (`detail/fields.tsx:89-103`), and settings connection errors/`TestResultBadge` (`project-form.tsx:599,763-782`). Replace all with `Notice`/`FieldError`.
- **M29. Destructive Button uses a status-colored focus ring.** `packages/ui/src/components/button.tsx:26` — `focus-visible:ring-destructive/20` directly violates rule 4 ("focus is always neutral"). Drop the overrides so the neutral `ring-ring/50` applies.
- **M30. Input and Textarea disagree on focus treatment.** `input.tsx:9-14` is deliberately border-only ("no ring glow"); `textarea.tsx:8` kept the stock ring. Align Textarea with Input.
- **M31. Alert's size axis is incoherent and partly unreachable.** `alert.tsx:24-28` — sizes `default`/`sm`/`md` where `md` is *larger* than `default`, and `Notice` only exposes `"md" | "sm"`, so Alert's default size can't be reached through the sanctioned wrapper. Rename to a monotonic scale.
- **M32. No canonical loading-button pattern.** At least 8 screens hand-assemble spinner + `disabled` with drifting icon sizes, and `ConfirmDialog`'s `busy` state only swaps the label with no spinner or `aria-busy`. Add a `loading` prop to Button (spinner + `aria-busy` + disabled).
- **M33. Read-only changelog uses `AlertDialog` semantics.** `changelog-dialog.tsx:32-33` — an informational viewer as `role="alertdialog"` (no light-dismiss, over-announced). Add a plain `Dialog` primitive for informational modals. (Also duplicates `max-w-lg` in its className.)
- **M34. Gallery does not show every primitive** (rule 10): no raw `Textarea`, `Toggle`/`ToggleGroup`, raw `Alert` variants, `Label`, or `Separator`. Notably `Textarea` is used nowhere in the renderer — dead DS surface or missing gallery contract entry.

### Copy & terminology

- **M35. Three names for one place: "Integrations tab" vs "AI Harnesses" vs "Agent".** `setup-hooks-step.tsx:54` says "revisit this anytime in the project's Integrations tab"; the settings nav labels it "AI Harnesses" (`project-form.tsx:484`); the route param is `?section=integrations`; the wizard step label is "Agent" (`setup-wizard.tsx:49`). Pick one user-facing term everywhere.
- **M36. "Changes" column means git-dirty files, not database changes.** `dashboard-table.tsx:37-47,161` — in an app about schema/data changes, an unlabeled amber count under "Changes" reads as DB drift, and the amber tone borrows warning semantics for routine dirtiness. Rename to "Uncommitted" and render muted.
- **M37. Garbled sentence on the hooks step.** `setup-hooks-step.tsx:40` — "the hook clones it a database branch and writes its env file" is ungrammatical at the exact moment the tool explains its core value.
- **M38. Settings suggests the `postgres` maintenance DB as the base connection.** `project-form.tsx:582` — placeholder `…@localhost:5432/postgres` contradicts the wizard's `…/myapp_development` example and the base-DB concept. Reuse the wizard's placeholder.
- **M39. Clicking a specific orphan opens the generic all-orphans panel.** `dashboard-table.tsx:287` — every orphan row calls `onSelect("orphans")`; the user must re-find the one they clicked. Carry the clicked name and scroll/emphasize that card.

---

## Low severity

- **L1.** The automatic pre-promote backup (the undo path) is never surfaced after promote completes — success copy omits which backup was taken (`action-outcome.ts:22-24`). Include the backup name or auto-reveal the Backups section.
- **L2.** Orphan-drop and backup-delete confirmations state no consequence (`orphans-detail.tsx:124`, `backups-section.tsx:96-102`), while worktree drop says "All branch-local data is lost." Add a uniform consequence sentence.
- **L3.** In-flight progress is invisible to assistive tech: activity-log spinner has no `role="status"` (`activity-log.tsx:88,109`), streamed lines aren't in a live region, busy label swaps aren't announced. Add `role="status"` on the collapsed activity line, `aria-busy` on action buttons.
- **L4.** Single top-level error boundary: a render crash in a detail component drops the whole window mid-operation (`main.tsx:35`). Add a panel-level boundary around the detail pane.
- **L5.** Footer "Settings"/"Components" buttons never show an active state on `/settings` / `/gallery` (`project-sidebar.tsx:72-85`). Add selected treatment + `aria-current="page"`.
- **L6.** Hover-revealed gear overlaps the tail of long project names (`project-sidebar.tsx:48-65`). Reserve trailing padding on hover.
- **L7.** "Project not found" auto-redirects in 2s and references a "dashboard" that isn't named anywhere else (`routes/_shell/projects/$projectId/edit.tsx:56-70`). Rephrase + add a "Go back now" button.
- **L8.** CLI section's loading state is a bare "…" (`app-settings.tsx:224-226`). Use "Checking…".
- **L9.** Identical fallback strings capitalized inconsistently side by side: "Loading topology…"/"No data" vs "loading topology…"/"no data" (`topology-view.tsx:430,436`). Extract and sentence-case.
- **L10.** No keyboard deselect on the canvas — Enter/Space selects but Escape does nothing (`topology-canvas.tsx:388-400`). Escape → `onSelect(null)`.
- **L11.** Promote-edge labels render at 9px, and the gold label hardcodes `fill: "#000"` (`topology-canvas.tsx:311,485`), violating the raw-var token rule. Bump to 10–11px and use a token.
- **L12.** Other hardcoded colors in JS-consumed spots: `flickering-grid.tsx:23` default `#9b9ba4`; `setup-wizard.tsx:174` `shadow-[0_8px_50px_0_rgba(0,0,0,0.3)]`.
- **L13.** Lazy "(s)" pluralization: "active connection(s)" (`orphans-detail.tsx:79,111,137`), "migration(s)" (`backups-section.tsx:122`), "event(s)" (`activity-log.tsx:111`). Conditional plurals.
- **L14.** Drop confirms use present tense for a future consequence — "`db` is dropped. All branch-local data is lost." (`worktree-detail.tsx:135`). Use "will be".
- **L15.** Busy button labels break sentence case: "running…", "promoting…", "sweeping…" (`base-detail.tsx:169,191`; `worktree-detail.tsx:259,559`; `orphans-detail.tsx:59`). Capitalize, or keep the verb ("Backing up…").
- **L16.** "Last commit" cell's hover `title` is the commit subject (already its own column) instead of the absolute date, unlike every other relative time (`dashboard-table.tsx:215-219`).
- **L17.** "← Back" uses a literal arrow character instead of a Lucide icon (`review-changes-screen.tsx:79`).
- **L18.** Diff cell hover-reveal threshold (40 chars) doesn't match pixel-width truncation (`max-w-64`) — clipped values under 40 chars have no reveal (`data-diff-view.tsx:421`). Always set `title={value}`.
- **L19.** `ConnectionField`'s label is a decorative lowercase `<span>` — unlabeled to AT, off-convention casing (`connection-field.tsx:19`). Wrap in the shared `Field`.
- **L20.** `provisioning-explainer.tsx:18-20` — "the database is marked" without saying as what; the orphan concept lands nowhere.
- **L21.** Integrations footnote packs detached-HEAD, Codex worktrees, and `/hooks` into one run-on (`project-integrations.tsx:49-60`). Split into per-tool hints.
- **L22.** Env section: "Key" row has no description/placeholder, and the Mode row's description repeats the section header verbatim (`project-form.tsx:679,691`).
- **L23.** Three unrelated components are all named `Field` (`packages/ui/.../field.tsx:56`, `labeled-field.tsx:54`, `detail/fields.tsx:12`). Rename the detail-pane one (e.g. `DetailRow`).
- **L24.** `FieldTitle` carries `data-slot="field-label"`, duplicating FieldLabel's slot (`field.tsx:92`). Should be `field-title`.
- **L25.** `required` on the labeled `Field` is visual-only — the control never receives `aria-required` (`labeled-field.tsx:64-68`). Publish through `FieldControlContext`.
- **L26.** Two competing screen-title scales: `settings-layout.tsx:44` h1 at `text-2xl` vs `section-header.tsx:17` at `text-lg`. Pick one.
- **L27.** Textarea keeps upstream's responsive `text-base md:text-sm` in a desktop-only app (`textarea.tsx:8`) — should be plain `text-sm` like Input.
- **L28.** Switch uses off-scale subpixel sizes (`h-[18.4px]`, `switch.tsx:14`) that render inconsistently across DPRs. Round to scale values.

---

## What's working well (no action)

- **One confirmation pattern.** `ConfirmDialog` is genuinely universal; Esc/outside-click can't dismiss mid-confirm; type-to-confirm re-validates when the gate turns on mid-dialog. Advisory previews (prune, purge) are explicitly non-authoritative and re-checked at execution time.
- **Centralized status semantics.** Canvas, table, tray, and detail panels all derive from core's `promote-presentation` — they cannot diverge. The "unreachable" state is honest everywhere.
- **No optimistic updates.** Topology state always comes from a fresh main-side poll, so the UI can't show a database that no longer exists. `use-action-runner` backfills the trailing error/exit when the streamed event loses the IPC race.
- **Delete-project ordering.** The project is only removed after the purge succeeds, keeping remaining DBs visible and retryable.
- **Reduced motion is exemplary** — global media rule, per-spinner `motion-reduce`, JS matchMedia gates in canvas components, and `CliDemoTerminal` respects it too.
- **Shell bones are strong:** persisted resizers with drag-batched DOM writes, an error boundary that moves focus to its heading, tray/window active-project sync, validated deep-linkable `?section=` params, stale-deep-link handling, and shared update presentation preventing banner/tray copy drift.
- **Clean token discipline overall:** no named Tailwind palette classes anywhere in the renderer; inline styles are layout-only or raw-var colors as required; the seven app-local composites exactly match the sanctioned list in ui-conventions.md.
- **Wizard recoverability:** Back always preserves input, re-Continue updates rather than duplicates, connection failures get a typed root error with retry, and the step indicator has proper `aria-current` + sr-only position text.
