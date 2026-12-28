import type { ActionKind, ActionRequest, ActionResult, ProjectSummary, TopologyGraph } from "@shared/domain";
import { createContext, useContext } from "react";

import type { ActivityEntry } from "../hooks/use-action-runner";
import type { DetailTab, SelectionId } from "../lib/selection";

export interface TopologyViewContextValue {
  busy: ActionKind | null;
  /** The whole in-flight request (kind + target worktree), for target-scoped busy labels. */
  busyRequest: ActionRequest | null;
  /** Aborts the window's in-flight action run (no-op when idle). */
  cancel: () => void;
  clear: () => void;
  error: string | null;
  graph: TopologyGraph | null;
  loading: boolean;
  project: ProjectSummary;
  refresh: () => Promise<void>;
  run: (request: ActionRequest) => Promise<ActionResult | null>;
  selectedId: SelectionId;
  setSelectedId: (id: SelectionId) => void;
  setTab: (tab: DetailTab) => void;
  /** The detail pane's active tab; always "overview" for non-worktree selections. */
  tab: DetailTab;
}

export const TopologyViewContext = createContext<TopologyViewContextValue | null>(null);

/** The live topology + action-runner state the diff sub-route and panes share. */
export function useTopologyView(): TopologyViewContextValue {
  const ctx = useContext(TopologyViewContext);

  if (!ctx) {
    throw new Error("useTopologyView must be used within a TopologyView");
  }

  return ctx;
}

/**
 * The streamed action-event log, deliberately OUTSIDE TopologyViewContextValue: it
 * updates ~2×/sec for the whole of a long run, and riding the shared context value
 * would re-render the panes, the memoized detail panel, and an open diff screen per
 * event. Only the activity log and the snapshot run tail subscribe here.
 */
export const ActivityLogContext = createContext<ActivityEntry[]>([]);

export function useActivityEvents(): ActivityEntry[] {
  return useContext(ActivityLogContext);
}
