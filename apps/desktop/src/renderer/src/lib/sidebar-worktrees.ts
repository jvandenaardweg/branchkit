// Verdicts come straight from core's promote-presentation (imported directly, not via
// the status-pill re-export surface, so this stays a pure node-testable module) — the
// dot must tell the same story as the detail pane and the tray, never a re-derivation.
import { type StatusTone, worktreeVerdict } from "@branchkit/core/promote-presentation";
import type { TopologyGraph, WorktreeNode } from "@shared/domain";

import { orderWorktreesByRecency } from "./worktree-order";

/** One sidebar row, fully computed: the component just renders it. */
export interface SidebarWorktreeItem {
  /** DB-state dot: tone escalates with the verdict; the title is the verdict headline. */
  dot: { title: string; tone: StatusTone };
  gitStats: { label: string; tone: "faint" | "muted" };
  path: string;
  /** "⌘1"…"⌘9" (Ctrl+1… off mac) for the first nine rows; null beyond. */
  shortcutHint: string | null;
  title: string;
}

/**
 * The row's second line: git drift vs main + uncommitted count (`↑2 ↓1 · 3 changed`),
 * nonzero halves only. All-quiet collapses to "in sync" when drift is known and "clean"
 * when it isn't (detached / no upstream ⇒ ahead/behind null). Mirrors the retired
 * table's muted-counts/faint-zero split: real numbers read muted, quiet labels faint.
 */
export function worktreeGitStatsLabel({ ahead, behind, dirtyCount }: Pick<WorktreeNode, "ahead" | "behind" | "dirtyCount">): {
  label: string;
  tone: "faint" | "muted";
} {
  const arrows = [ahead !== null && ahead > 0 ? `↑${ahead}` : null, behind !== null && behind > 0 ? `↓${behind}` : null]
    .filter(Boolean)
    .join(" ");

  const changed = dirtyCount > 0 ? `${dirtyCount} changed` : "";

  if (arrows && changed) {
    return { label: `${arrows} · ${changed}`, tone: "muted" };
  }

  if (arrows || changed) {
    return { label: arrows || changed, tone: "muted" };
  }

  return { label: ahead === null || behind === null ? "clean" : "in sync", tone: "faint" };
}

/**
 * The active project's sidebar rows, in the one canonical order
 * ({@link orderWorktreesByRecency}) that also defines the ⌘1–9 hotkey indices — the
 * caller hands this same array to both so the mapping cannot diverge from the pixels.
 */
export function sidebarWorktreeItems(graph: TopologyGraph, { isMac }: { isMac: boolean }): SidebarWorktreeItem[] {
  return orderWorktreesByRecency(graph.worktrees).map((wt, index) => {
    const verdict = worktreeVerdict({
      baseCollationMismatch: graph.base?.collationMismatch ?? null,
      dbExists: wt.dbExists,
      migrations: wt.migrations,
      reachable: graph.reachable,
      slugCollisionBranches: wt.slugCollisionBranches,
    });

    return {
      dot: { title: verdict.headline, tone: verdict.tone },
      gitStats: worktreeGitStatsLabel(wt),
      path: wt.path,
      shortcutHint: index < 9 ? (isMac ? `⌘${index + 1}` : `Ctrl+${index + 1}`) : null,
      title: wt.branch ?? "(detached)",
    };
  });
}
