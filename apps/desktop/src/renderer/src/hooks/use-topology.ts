import type { TopologyGraph } from "@shared/domain";
import { useCallback, useEffect, useState } from "react";

interface TopologyState {
  error: string | null;
  graph: TopologyGraph | null;
  loading: boolean;
  refresh: () => Promise<void>;
}

/**
 * Subscribes to the single main-process topology poll (push model) instead of polling
 * itself: an initial `topology.get` (which also points the poll at this project), then
 * live `topology.onUpdate` pushes. `refresh()` asks main to re-poll now; the result
 * arrives via the same push channel.
 */
export function useTopology(projectId: string | null): TopologyState {
  const [graph, setGraph] = useState<TopologyGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!projectId) {
      return;
    }
    await window.api.topology.refresh().catch(() => {
      // a failed poll surfaces as an unreachable graph on the next push
    });
  }, [projectId]);

  useEffect(() => {
    // A late response for a previous project must not clobber the graph (it drives
    // destructive actions), so ignore anything once this effect is torn down and filter
    // pushes by projectId.
    let cancelled = false;

    if (!projectId) {
      setGraph(null);
      setError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    window.api.topology
      .get(projectId)
      .then((next) => {
        if (cancelled) {
          return;
        }
        setGraph(next);
        setError(null);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) {
          return;
        }
        setGraph(null);
        setError(err instanceof Error ? err.message : "failed to load topology");
        setLoading(false);
      });

    const off = window.api.topology.onUpdate((update) => {
      if (cancelled || update.projectId !== projectId) {
        return;
      }
      setGraph(update.graph);
      setError(null);
      setLoading(false);
    });

    return () => {
      cancelled = true;
      off();
    };
  }, [projectId]);

  return { error, graph, loading, refresh };
}
