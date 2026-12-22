import type { TopologyGraph } from "@shared/domain";
import { createContext, type ReactNode, useContext, useMemo } from "react";

import { useTopology } from "./use-topology";

interface TopologyDataValue {
  error: string | null;
  graph: TopologyGraph | null;
  loading: boolean;
  /** The project the graph belongs to; null on non-topology screens (no subscription). */
  projectId: string | null;
  refresh: () => Promise<void>;
}

const TopologyDataContext = createContext<TopologyDataValue | null>(null);

/**
 * Hoists the single `useTopology` subscription to the shell so the sidebar's worktree
 * rows and the project screen read the same live graph. INVARIANT: `projectId` must be
 * gated on the topology screen's route MATCH, never the raw `$projectId` URL param —
 * `topology.get` repoints main's single poll (and thus the tray), and the edit route
 * also carries `$projectId` (the sidebar can open a NON-active project's settings), so
 * a param-fed provider would silently repoint the poll to a project the user isn't on.
 * Deliberately not keyed by project: keying would remount the whole shell subtree on
 * every switch (use-topology resets its own state on a projectId change instead).
 */
export function TopologyDataProvider({ children, projectId }: { children: ReactNode; projectId: string | null }) {
  const { error, graph, loading, refresh } = useTopology(projectId);
  const value = useMemo<TopologyDataValue>(
    () => ({ error, graph, loading, projectId, refresh }),
    [error, graph, loading, projectId, refresh]
  );
  return <TopologyDataContext.Provider value={value}>{children}</TopologyDataContext.Provider>;
}

/** The hoisted live graph; throws outside {@link TopologyDataProvider}. */
export function useTopologyData(): TopologyDataValue {
  const ctx = useContext(TopologyDataContext);
  if (!ctx) {
    throw new Error("useTopologyData must be used within a TopologyDataProvider");
  }
  return ctx;
}
