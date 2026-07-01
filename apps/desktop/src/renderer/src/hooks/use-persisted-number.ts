import { useCallback, useState } from "react";

/** A number clamped to [min, max], remembered in localStorage under `key`. */
export function usePersistedNumber(
  key: string,
  fallback: number,
  { min, max }: { min: number; max: number }
): [number, (value: number) => void] {
  const [value, setValue] = useState(() => {
    const stored = Number.parseFloat(localStorage.getItem(key) ?? "");
    return Number.isFinite(stored) ? Math.min(max, Math.max(min, stored)) : fallback;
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
