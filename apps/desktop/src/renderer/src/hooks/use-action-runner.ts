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
      const append = (event: ActionEvent) => {
        const id = nextId.current++;
        setEvents((prev) => [...prev, { ...event, id }]);
      };

      try {
        const handle = window.api.runAction(projectId, request, append);
        cancelRef.current = handle.cancel;
        await handle.done;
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
