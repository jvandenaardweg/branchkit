/**
 * Calls `stop` once `signal` is aborted, at once when it already is: then its event never comes. Returns what takes that back. Lint
 * refuses to listen for the event anywhere else.
 */
export function onAbort(signal: AbortSignal | undefined, stop: () => void): () => void {
  if (signal?.aborted) {
    stop();
  }

  signal?.addEventListener("abort", stop, { once: true });

  return () => signal?.removeEventListener("abort", stop);
}
