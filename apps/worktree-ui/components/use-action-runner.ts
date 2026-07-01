"use client";

import { useCallback, useRef, useState } from "react";
import type { ActionEvent, ActionKind, ActionRequest } from "@/lib/action-types";

export interface ActivityEntry extends ActionEvent {
  id: number;
}

interface ActionRunnerState {
  busy: ActionKind | null;
  clear: () => void;
  events: ActivityEntry[];
  run: (request: ActionRequest) => Promise<void>;
}

function parseSseChunk(buffer: string): { events: ActionEvent[]; rest: string } {
  const parts = buffer.split("\n\n");
  const rest = parts.pop() ?? "";
  const events: ActionEvent[] = [];
  for (const part of parts) {
    const line = part.split("\n").find((l) => l.startsWith("data: "));
    if (line) {
      try {
        events.push(JSON.parse(line.slice("data: ".length)) as ActionEvent);
      } catch {
        // ignore malformed frame
      }
    }
  }
  return { events, rest };
}

export function useActionRunner(onComplete: () => void): ActionRunnerState {
  const [busy, setBusy] = useState<ActionKind | null>(null);
  const [events, setEvents] = useState<ActivityEntry[]>([]);
  // Monotonic across runs; captured synchronously so batched state updaters can't
  // read the same value twice (which produced duplicate React keys).
  const nextId = useRef(0);

  const run = useCallback(
    async (request: ActionRequest) => {
      if (busy) {
        return;
      }
      setBusy(request.kind);
      const append = (event: ActionEvent) => {
        const id = nextId.current++;
        setEvents((prev) => [...prev, { ...event, id }]);
      };

      try {
        const response = await fetch("/api/actions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
        });
        if (!response.body) {
          throw new Error("no response stream");
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const { events: parsed, rest } = parseSseChunk(buffer);
          buffer = rest;
          for (const event of parsed) {
            append(event);
          }
        }
        // Flush the decoder and parse any final frame the server didn't terminate
        // with a blank line, so the closing `exit` event is never dropped.
        buffer += decoder.decode();
        const { events: tail } = parseSseChunk(buffer.endsWith("\n\n") ? buffer : `${buffer}\n\n`);
        for (const event of tail) {
          append(event);
        }
      } catch (error) {
        append({ type: "error", data: error instanceof Error ? error.message : "action failed" });
      } finally {
        setBusy(null);
        onComplete();
      }
    },
    [busy, onComplete]
  );

  const clear = useCallback(() => setEvents([]), []);

  return { busy, clear, events, run };
}
