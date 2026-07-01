import { useCallback, useState } from "react";

const MIN_WIDTH = 180;
const MAX_WIDTH = 420;

function clamp(value: number): number {
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, value));
}

/** A panel width in px clamped to [180, 420], remembered in localStorage under `key`. */
export function usePersistedWidth(key: string, fallback: number): [number, (value: number) => void] {
  const [width, setWidth] = useState(() => {
    const stored = Number.parseFloat(localStorage.getItem(key) ?? "");
    return Number.isFinite(stored) ? clamp(stored) : fallback;
  });

  const update = useCallback(
    (value: number) => {
      const next = clamp(value);
      setWidth(next);
      localStorage.setItem(key, String(next));
    },
    [key]
  );

  return [width, update];
}
