import type { ActivityEntry } from "../hooks/use-action-runner";
import { cn } from "../lib/cn";
import { RefreshIcon } from "./icons";
import { Button } from "./ui/button";

const LINE_TONE: Record<ActivityEntry["type"], string> = {
  start: "text-text",
  log: "text-muted",
  error: "text-red",
  exit: "text-faint",
};

/**
 * A failed run ends with an exit event right after the error that explains it, so a bare
 * "— exit 1 —" would hide the one line the user needs; surface that error instead.
 */
function displayEvent(events: ActivityEntry[]): ActivityEntry {
  const latest = events[events.length - 1];
  if (latest.type === "exit" && String(latest.data) !== "0") {
    return events.findLast((event) => event.type === "error") ?? latest;
  }
  return latest;
}

export function ActivityLog({ busy, events, onClear }: { busy: boolean; events: ActivityEntry[]; onClear: () => void }) {
  if (events.length === 0) {
    return null;
  }
  const shown = displayEvent(events);
  return (
    <div className="flex shrink-0 items-center gap-2 rounded-xl border border-line bg-panel px-3 py-1.5 text-xs">
      {busy ? <RefreshIcon className="size-3.5 shrink-0 animate-spin text-muted" /> : null}
      <span className={cn("min-w-0 flex-1 truncate font-mono", LINE_TONE[shown.type])}>
        {shown.type === "exit" ? `— exit ${shown.data} —` : shown.data}
      </span>
      <Button className="shrink-0" onClick={onClear} size="sm" variant="ghost">
        Clear
      </Button>
    </div>
  );
}
