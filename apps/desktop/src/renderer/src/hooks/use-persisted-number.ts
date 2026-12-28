import { useCallback, useState } from "react";

/** A number clamped to [min, max], remembered in localStorage under `key`. */
export function usePersistedNumber(
  key: string,
  fallback: number,
  { min, max }: { min: number; max: number }
): [number, (value: number) => void] {
  const [value, setValue] = useState(() => {
    const stored = localStorage.getItem(key);
    // Missing key must yield the fallback: Number(null ?? "") is 0, which is finite
    // and would clamp every first launch to `min` instead of the default.
    const parsed = stored === null || stored.trim() === "" ? Number.NaN : Number(stored);

    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
  });

  const update = useCallback(
    (next: number) => {
      const clamped = Math.min(max, Math.max(min, next));

      setValue(clamped);
      localStorage.setItem(key, String(clamped));
    },
    [key, min, max]
  );

  return [value, update];
}
