import type { ActionKind, ActionRequest, ActionResult, ProjectSummary, TopologyGraph } from "@shared/domain";
import { createContext, useContext } from "react";

import type { ActivityEntry } from "../hooks/use-action-runner";
import type { SelectionId } from "./topology-canvas";

export interface TopologyViewContextValue {
  busy: ActionKind | null;
  /** The whole in-flight request (kind + target worktree), for target-scoped busy labels. */
  busyRequest: ActionRequest | null;
  /** Aborts the window's in-flight action run (no-op when idle). */
  cancel: () => void;
  clear: () => void;
  error: string | null;
  events: ActivityEntry[];
  graph: TopologyGraph | null;
  loading: boolean;
  project: ProjectSummary;
  refresh: () => void;
  run: (request: ActionRequest) => Promise<ActionResult | null>;
  selectedId: SelectionId;
  setSelectedId: (id: SelectionId) => void;
  setShowAll: (value: boolean) => void;
  showAll: boolean;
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
