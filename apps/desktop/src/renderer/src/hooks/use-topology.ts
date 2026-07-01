import type { TopologyGraph } from "@shared/domain";
import { useCallback, useEffect, useRef, useState } from "react";

interface TopologyState {
  error: string | null;
  graph: TopologyGraph | null;
  loading: boolean;
  refresh: () => Promise<void>;
}

const POLL_INTERVAL_MS = 8000;

export function useTopology(projectId: string | null): TopologyState {
  const [graph, setGraph] = useState<TopologyGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Monotonic token: a fetch only applies its result if it is still the latest
  // request, so an in-flight fetch for a previous project can't clobber the graph
  // after the user switches projects (the graph drives destructive actions).
  const requestRef = useRef(0);

  const refresh = useCallback(async () => {
    const requestId = ++requestRef.current;
    const isStale = () => requestRef.current !== requestId;
    if (!projectId) {
      setGraph(null);
      setError(null);
      setLoading(false);
      return;
    }
    try {
      const next = await window.api.topology.get(projectId);
      if (isStale()) {
        return;
      }
      setGraph(next);
      setError(null);
    } catch (err) {
      if (isStale()) {
        return;
      }
      setGraph(null);
      setError(err instanceof Error ? err.message : "failed to load topology");
    } finally {
      if (!isStale()) {
        setLoading(false);
      }
    }
  }, [projectId]);

  useEffect(() => {
    setLoading(true);
    refresh();
    const timer = setInterval(refresh, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  return { error, graph, loading, refresh };
}
