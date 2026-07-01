"use client";

import { useCallback, useEffect, useState } from "react";
import type { TopologyGraph } from "@/lib/types";

interface TopologyState {
  error: string | null;
  graph: TopologyGraph | null;
  loading: boolean;
  refresh: () => Promise<void>;
}

const POLL_INTERVAL_MS = 8000;

export function useTopology(): TopologyState {
  const [graph, setGraph] = useState<TopologyGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/topology", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload.error ?? "failed to load topology");
      }
      setGraph(payload as TopologyGraph);
      setError(null);
    } catch (err) {
      // Drop the stale graph so the canvas shows the error fallback instead of
      // continuing to render data that may no longer reflect reality.
      setGraph(null);
      setError(err instanceof Error ? err.message : "failed to load topology");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  return { error, graph, loading, refresh };
}
