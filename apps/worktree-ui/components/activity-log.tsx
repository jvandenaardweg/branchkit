"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import type { ActivityEntry } from "./use-action-runner";

const LINE_TONE: Record<ActivityEntry["type"], string> = {
  start: "text-text",
  log: "text-muted",
  error: "text-red",
  exit: "text-faint",
};

export function ActivityLog({ events, onClear }: { events: ActivityEntry[]; onClear: () => void }) {
  if (events.length === 0) {
    return null;
  }
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-panel">
      <div className="flex items-center justify-between border-line border-b px-4 py-2">
        <span className="font-medium text-sm text-text">Activity</span>
        <Button onClick={onClear} size="sm" variant="ghost">
          Clear
        </Button>
      </div>
      <div className="max-h-64 overflow-y-auto p-3 font-mono text-xs">
        {events.map((event) => (
          <div className={cn("whitespace-pre-wrap py-0.5", LINE_TONE[event.type])} key={event.id}>
            {event.type === "exit" ? `— exit ${event.data} —` : event.data}
          </div>
        ))}
      </div>
    </div>
  );
}
