import { notificationFor } from "@shared/action-outcome";
import type { ActionEvent, ActionKind, ActionRequest, ActionResult } from "@shared/domain";
import { useCallback, useRef, useState } from "react";

import { useToast } from "../components/ui/toast";

export interface ActivityEntry extends ActionEvent {
  /** When the event reached the renderer (epoch ms) — effectively emit time for a local app. */
  at: number;
  id: number;
  /** Pre-formatted at-time: formatted once on append, never per line per render. */
  timeLabel: string;
}

/** Hard backstop so a very long run can't grow the log (and its render cost) unboundedly. */
const MAX_ACTIVITY_ENTRIES = 1000;

interface ActionRunnerState {
  busy: ActionKind | null;
  cancel: () => void;
  clear: () => void;
  events: ActivityEntry[];
  /** Resolves with the action's outcome; null when the run never started (busy / no project). */
  run: (request: ActionRequest) => Promise<ActionResult | null>;
}

export function useActionRunner(projectId: string | null, onComplete: () => void): ActionRunnerState {
  const [busy, setBusy] = useState<ActionKind | null>(null);
  const [events, setEvents] = useState<ActivityEntry[]>([]);
  // Monotonic across runs; captured synchronously so batched updates can't reuse an id.
  const nextId = useRef(0);
  const cancelRef = useRef<(() => void) | null>(null);
  const toast = useToast();

  const run = useCallback(
    async (request: ActionRequest): Promise<ActionResult | null> => {
      if (busy || !projectId) {
        return null;
      }
      setBusy(request.kind);
      let sawExit = false;
      const append = (event: ActionEvent) => {
        sawExit ||= event.type === "exit";
        const id = nextId.current++;
        const at = Date.now();
        const entry: ActivityEntry = { ...event, at, id, timeLabel: new Date(at).toLocaleTimeString(undefined, { hour12: false }) };
        setEvents((prev) => {
          // A dump/restore streams a progress tick every 500ms — a 10-minute
          // promote is ~1,200 lines of the same bar. Roll consecutive progress
          // ticks for one step into a single line; start/step/log history stays.
          const last = prev.at(-1);
          const coalesce = event.type === "progress" && last?.type === "progress" && last.step === event.step;
          const next = coalesce ? [...prev.slice(0, -1), entry] : [...prev, entry];
          return next.length > MAX_ACTIVITY_ENTRIES ? next.slice(-MAX_ACTIVITY_ENTRIES) : next;
        });
      };
      // Same copy as main's native notifications — the toast is the in-window
      // confirmation for runs started here.
      const announce = (code: number) => {
        const spec = notificationFor(request.kind, code === 0 ? 0 : 1);
        if (spec) {
          toast({ description: spec.body, title: spec.title, type: code === 0 ? "success" : "error" });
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
        announce(result.code);
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : "action failed";
        append({ type: "error", data: message });
        announce(1);
        return { code: 1, error: message };
      } finally {
        cancelRef.current = null;
        setBusy(null);
        onComplete();
      }
    },
    [busy, projectId, onComplete, toast]
  );

  const cancel = useCallback(() => cancelRef.current?.(), []);
  const clear = useCallback(() => setEvents([]), []);

  return { busy, cancel, clear, events, run };
}
