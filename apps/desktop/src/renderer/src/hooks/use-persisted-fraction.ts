import { useCallback, useState } from "react";

const MIN_FRACTION = 0.25;
const MAX_FRACTION = 0.85;

function clamp(value: number): number {
  return Math.min(MAX_FRACTION, Math.max(MIN_FRACTION, value));
}

/** A split fraction clamped to [0.25, 0.85], remembered in localStorage under `key`. */
export function usePersistedFraction(key: string, fallback: number): [number, (value: number) => void] {
  const [fraction, setFraction] = useState(() => {
    const stored = Number.parseFloat(localStorage.getItem(key) ?? "");
    return Number.isFinite(stored) ? clamp(stored) : fallback;
  });

  const update = useCallback(
    (value: number) => {
      const next = clamp(value);
      setFraction(next);
      localStorage.setItem(key, String(next));
    },
    [key]
  );

  return [fraction, update];
}
