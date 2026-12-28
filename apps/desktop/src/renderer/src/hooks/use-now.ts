import { useEffect, useState } from "react";

function bucket(ms: number, intervalMs: number): number {
  return Math.floor(ms / intervalMs) * intervalMs;
}

/**
 * Epoch ms, bucketed to `intervalMs` so consecutive reads within the same bucket are
 * identical — React bails out of the setState, and the value is a meaningful
 * `useMemo` dependency (one recompute per bucket, not per render).
 */
export function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => bucket(Date.now(), intervalMs));

  useEffect(() => {
    const timer = setInterval(() => setNow(bucket(Date.now(), intervalMs)), intervalMs);

    return () => clearInterval(timer);
  }, [intervalMs]);

  return now;
}
