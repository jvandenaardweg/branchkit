import type { ActionEvent, ActionKind, ActionRequest } from "@shared/domain";
import { useCallback, useRef, useState } from "react";

export interface ActivityEntry extends ActionEvent {
  id: number;
}

interface ActionRunnerState {
  busy: ActionKind | null;
  cancel: () => void;
  clear: () => void;
  events: ActivityEntry[];
  run: (request: ActionRequest) => Promise<void>;
}

export function useActionRunner(projectId: string | null, onComplete: () => void): ActionRunnerState {
  const [busy, setBusy] = useState<ActionKind | null>(null);
  const [events, setEvents] = useState<ActivityEntry[]>([]);
  // Monotonic across runs; captured synchronously so batched updates can't reuse an id.
  const nextId = useRef(0);
  const cancelRef = useRef<(() => void) | null>(null);

  const run = useCallback(
    async (request: ActionRequest) => {
      if (busy || !projectId) {
        return;
      }
      setBusy(request.kind);
      let sawExit = false;
      const append = (event: ActionEvent) => {
        sawExit ||= event.type === "exit";
        const id = nextId.current++;
        setEvents((prev) => [...prev, { ...event, id }]);
      };

      try {
        const handle = window.api.runAction(projectId, request, append);
        cancelRef.current = handle.cancel;
        const result = await handle.done;
        // The trailing streamed error/exit can lose the IPC race against `done` and get
        // dropped; the result is authoritative, so backfill the log's final lines.
        if (result.code !== 0 && !sawExit) {
          if (result.error) {
            append({ type: "error", data: result.error });
          }
          append({ type: "exit", data: "1" });
        }
      } catch (error) {
        append({ type: "error", data: error instanceof Error ? error.message : "action failed" });
      } finally {
        cancelRef.current = null;
        setBusy(null);
        onComplete();
      }
    },
    [busy, projectId, onComplete]
  );

  const cancel = useCallback(() => cancelRef.current?.(), []);
  const clear = useCallback(() => setEvents([]), []);

  return { busy, cancel, clear, events, run };
}
