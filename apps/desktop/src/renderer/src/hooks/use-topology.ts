import type { TopologyGraph } from "@shared/domain";
import { useCallback, useEffect, useState } from "react";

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

  const refresh = useCallback(async () => {
    if (!projectId) {
      setGraph(null);
      setError(null);
      setLoading(false);
      return;
    }
    try {
      const next = await window.api.topology.get(projectId);
      setGraph(next);
      setError(null);
    } catch (err) {
      setGraph(null);
      setError(err instanceof Error ? err.message : "failed to load topology");
    } finally {
      setLoading(false);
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
