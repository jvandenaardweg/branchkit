import { notificationFor } from "@shared/action-outcome";
import type { ActionEvent, ActionKind, ActionRequest, ActionResult } from "@shared/domain";
import { useCallback, useRef, useState } from "react";

import { useToast } from "../components/ui/toast";

export interface ActivityEntry extends ActionEvent {
  /** When the event reached the renderer (epoch ms) — effectively emit time for a local app. */
  at: number;
  id: number;
}

interface ActionRunnerState {
  busy: ActionKind | null;
  /** The whole in-flight request (kind + target), so views can scope busy labels to the acted-on worktree. */
  busyRequest: ActionRequest | null;
  cancel: () => void;
  clear: () => void;
  events: ActivityEntry[];
  /** Resolves with the action's outcome; null when the run never started (busy / no project). */
  run: (request: ActionRequest) => Promise<ActionResult | null>;
}

export function useActionRunner(projectId: string | null, onComplete: () => void): ActionRunnerState {
  const [busyRequest, setBusyRequest] = useState<ActionRequest | null>(null);
  const [events, setEvents] = useState<ActivityEntry[]>([]);
  // Monotonic across runs; captured synchronously so batched updates can't reuse an id.
  const nextId = useRef(0);
  const cancelRef = useRef<(() => void) | null>(null);
  const toast = useToast();

  const run = useCallback(
    async (request: ActionRequest): Promise<ActionResult | null> => {
      if (busyRequest || !projectId) {
        return null;
      }
      setBusyRequest(request);
      let sawExit = false;
      const append = (event: ActionEvent) => {
        sawExit ||= event.type === "exit";
        const id = nextId.current++;
        const at = Date.now();
        setEvents((prev) => [...prev, { ...event, at, id }]);
      };
      // Same copy as main's native notifications — the toast is the in-window
      // confirmation for runs started here. Failures append the actual error so
      // the cause is readable without digging through the activity log.
      const announce = (result: ActionResult) => {
        const spec = notificationFor(request.kind, result.code === 0 ? 0 : 1);
        if (spec) {
          const description = result.code === 0 || !result.error ? spec.body : `${spec.body} ${result.error}`;
          toast({ description, title: spec.title, type: result.code === 0 ? "success" : "error" });
        }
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
        announce(result);
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : "action failed";
        append({ type: "error", data: message });
        announce({ code: 1, error: message });
        return { code: 1, error: message };
      } finally {
        cancelRef.current = null;
        setBusyRequest(null);
        onComplete();
      }
    },
    [busyRequest, projectId, onComplete, toast]
  );

  const cancel = useCallback(() => cancelRef.current?.(), []);
  const clear = useCallback(() => setEvents([]), []);

  return { busy: busyRequest?.kind ?? null, busyRequest, cancel, clear, events, run };
}
