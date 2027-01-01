/**
 * What the CLI says when ctrl+c or a kill ends it. Without it a command ends without a word, and a copy that was stopped reads
 * the same as one that is stuck or done.
 */
import type { Io } from "./io";

const SIGNALS = ["SIGINT", "SIGTERM"] as const;

/** Ends the process by `signal` itself, once what was printed is out: the shell then stops a script that it ran this in. */
function dieFrom(signal: NodeJS.Signals): void {
  process.stderr.write("", () => process.kill(process.pid, signal));
}

/**
 * From here on a signal prints one line and ends the process. Anything else that listens for it decides by itself: the command
 * that `run` started, the full-screen list, a promote that first finishes. Returns what ends this.
 */
export function sayWhenStopped(io: Io, end = dieFrom): () => void {
  const listeners = new Map<NodeJS.Signals, () => void>();

  const leave = (): void => {
    for (const [signal, listener] of listeners) {
      process.off(signal, listener);
    }
  };

  for (const signal of SIGNALS) {
    const onSignal = (): void => {
      if (process.listenerCount(signal) > 1) {
        return;
      }

      // Without a listener the signal ends the process, as it did before.
      leave();
      io.loading?.(null);
      io.err("stopped before it was done");
      end(signal);
    };

    listeners.set(signal, onSignal);
    // First, so that it still sees a listener that is only there for one signal.
    process.prependListener(signal, onSignal);
  }

  return leave;
}
