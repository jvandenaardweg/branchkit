import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

// Last-known values, surviving unmounts, so a remounted screen paints the real state on
// its first frame instead of a placeholder that visibly corrects itself (e.g. the
// Automatic-updates switch animating off→on) once the IPC read resolves.
const cache = new Map<string, unknown>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function write(key: string, value: unknown): void {
  cache.set(key, value);

  for (const listener of listeners) {
    listener();
  }
}

/**
 * An IPC-read value with the standard "main/disk is the source of truth" lifecycle —
 * loaded on mount, re-read on window focus — seeded from the last value seen under
 * `key` so remounts don't flash a placeholder (stale-while-revalidate). `null` only
 * until the first-ever load resolves. `setValue` is for writes whose IPC call returns
 * the new state; `reload` re-runs `load` on demand. Load failures go to `onError`;
 * the previous value stays visible.
 */
export function useCachedIpcValue<T>(
  key: string,
  load: () => Promise<T>,
  onError: (err: unknown) => void
): [T | null, (next: T) => void, () => Promise<void>] {
  const value = useSyncExternalStore(subscribe, () => (cache.get(key) as T | undefined) ?? null);

  // The load/onError closures change identity every render; refs keep `reload` stable
  // per key so the mount-and-focus effect doesn't re-run (and re-fetch) on each render.
  const loadRef = useRef(load);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    loadRef.current = load;
    onErrorRef.current = onError;
  });

  const setValue = useCallback((next: T) => write(key, next), [key]);

  const reload = useCallback(async () => {
    try {
      write(key, await loadRef.current());
    } catch (err) {
      onErrorRef.current(err);
    }
  }, [key]);

  useEffect(() => {
    const update = () => void reload();

    update();
    window.addEventListener("focus", update);

    return () => window.removeEventListener("focus", update);
  }, [reload]);

  return [value, setValue, reload];
}
