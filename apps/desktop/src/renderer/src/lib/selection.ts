/**
 * Selection + detail-tab state for the project screen, shared by the sidebar rows, the
 * topology canvas, and the detail pane. Both live in the project route's search params
 * (`?sel=…&tab=…`), so this module is pure string (de)serialization: the parsers shape
 * untrusted URL values, and the search writers keep the reset-tab-on-selection-change
 * rule in one tested place.
 */

/**
 * What the project screen has selected. Shapes: `"base" | "snapshot" | "orphans" |
 * "orphan:<dbName>" | "wt:<absolute worktree path>"`, or null for no selection.
 */
export type SelectionId = string | null;

/** Which detail-pane tab is showing. Only a worktree selection has tabs. */
export type DetailTab = "data" | "overview" | "schema";

/** The project route's search params; both optional (absent = no selection / Overview). */
export interface ProjectSearch {
  sel?: string;
  tab?: "data" | "schema";
}

export function worktreeSelectionId(path: string): string {
  return `wt:${path}`;
}

/** The worktree path a selection addresses, or null for non-worktree selections. */
export function selectionWorktreePath(sel: SelectionId): string | null {
  return sel?.startsWith("wt:") ? sel.slice("wt:".length) : null;
}

/** Shape-validate an untrusted `?sel` value — anything but a known id shape drops to undefined. */
export function parseSelectionParam(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  if (value === "base" || value === "snapshot" || value === "orphans") {
    return value;
  }

  if (value.startsWith("orphan:") && value.length > "orphan:".length) {
    return value;
  }

  if (value.startsWith("wt:") && value.length > "wt:".length) {
    return value;
  }

  return undefined;
}

/** Shape-validate an untrusted `?tab` value. Overview is the absent default, never a param. */
export function parseTabParam(value: unknown): "data" | "schema" | undefined {
  return value === "data" || value === "schema" ? value : undefined;
}

/** The tab to render: non-worktree selections always show Overview, whatever the URL says. */
export function resolveTab(sel: SelectionId, tab: "data" | "schema" | undefined): DetailTab {
  if (!sel?.startsWith("wt:")) {
    return "overview";
  }

  return tab ?? "overview";
}

/**
 * Next search after selecting `next`: a CHANGED selection drops the tab (reset to
 * Overview), re-selecting the same one keeps it. Atomic — one search write, no effects.
 */
export function searchForSelection(prev: ProjectSearch, next: SelectionId): ProjectSearch {
  if (next === null) {
    return {};
  }

  return prev.sel === next ? { sel: next, tab: prev.tab } : { sel: next };
}

/** Next search after switching tabs; Overview is expressed by omitting `tab`. */
export function searchForTab(prev: ProjectSearch, tab: DetailTab): ProjectSearch {
  return { ...prev, tab: tab === "overview" ? undefined : tab };
}
