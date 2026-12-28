import { type DependencyList, useEffect } from "react";

/**
 * Runs `load` (an IPC read) whenever `deps` change and hands its result to `onResult` — or
 * a failure to `onError` — unless the deps changed again or the component unmounted first,
 * so a slow reply can never overwrite newer state. Without `onError` a rejection propagates
 * unhandled, as a bare `.then` would.
 */
export function useIpcResult<T>(
  load: () => Promise<T>,
  onResult: (value: T) => void,
  onError: ((err: unknown) => void) | undefined,
  deps: DependencyList
): void {
  useEffect(() => {
    let cancelled = false;

    void load().then(
      (value) => {
        if (!cancelled) {
          onResult(value);
        }
      },
      onError &&
        ((err: unknown) => {
          if (!cancelled) {
            onError(err);
          }
        })
    );

    return () => {
      cancelled = true;
    };
    // The caller's deps identify the fetch; load/onResult/onError are that render's closures.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
