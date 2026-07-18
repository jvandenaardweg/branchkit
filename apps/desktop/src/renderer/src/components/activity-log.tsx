import { Button } from "@branchkit/ui/components/button";
import { Spinner } from "@branchkit/ui/components/spinner";
import { cn } from "@branchkit/ui/lib/utils";
import { memo, useEffect, useRef, useState } from "react";

import type { ActivityEntry } from "../hooks/use-action-runner";
import { ChevronDownIcon } from "./icons";
import { useActivityEvents } from "./topology-view-context";

const LINE_TONE: Record<ActivityEntry["type"], string> = {
  start: "text-foreground",
  log: "text-muted-foreground",
  error: "text-red",
  exit: "text-faint",
  "step:start": "text-foreground",
  "step:done": "text-muted-foreground",
  progress: "text-faint",
};

/**
 * One action event as a log line — timestamp + the shared tone/exit formatting for
 * every surface that renders an ActivityEntry. Memoized: entries are immutable, so
 * existing lines skip re-rendering when a new event lands in the list around them.
 */
export const ActivityLine = memo(function ActivityLine({ className, event }: { className?: string; event: ActivityEntry }) {
  return (
    <span className={cn("flex min-w-0 items-baseline gap-2 font-mono", className)}>
      <span className="shrink-0 text-faint">{event.timeLabel}</span>
      <span className={cn("min-w-0 flex-1 truncate", LINE_TONE[event.type])} title={event.data}>
        {event.type === "exit" ? `— exit ${event.data} —` : event.data}
      </span>
    </span>
  );
});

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

export function ActivityLog({
  busy,
  className,
  onCancel,
  onClear,
}: {
  busy: boolean;
  /** Layout-only overrides from the split layout (e.g. a different expanded height cap). */
  className?: string;
  /** Aborts the streaming run — shown as a Cancel button while busy. */
  onCancel?: () => void;
  onClear: () => void;
}) {
  // Subscribed here (not via props) so per-event re-renders stay inside the log.
  const events = useActivityEvents();
  const [expanded, setExpanded] = useState(false);
  // Drives the "jump to latest" pill: false while the user has scrolled up from the end.
  const [atBottom, setAtBottom] = useState(true);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // Follow the newest line while an action streams, but stop the moment the user
  // scrolls up to read — re-engage when they scroll back to the end.
  const stickToEndRef = useRef(true);

  const jumpToLatest = () => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      stickToEndRef.current = true;
      setAtBottom(true);
    }
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (expanded && events.length > 0 && el && stickToEndRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [expanded, events]);

  const toggle = (
    <Button
      aria-expanded={expanded}
      aria-label={expanded ? "Collapse activity log" : "Expand activity log"}
      className="shrink-0"
      onClick={() => {
        stickToEndRef.current = true;
        setAtBottom(true);
        setExpanded(!expanded);
      }}
      size="sm"
      square
      variant="secondary"
    >
      <ChevronDownIcon className={cn(!expanded && "rotate-180")} />
    </Button>
  );

  if (!expanded) {
    return (
      <div className={cn("flex shrink-0 items-center gap-2 border-border border-b bg-card px-4 py-1.5 text-xs", className)}>
        {/* role=status: the latest line (and the busy spinner's presence) is the one progress
            signal assistive tech gets for an in-flight run — announce it politely. */}
        <span className="flex min-w-0 flex-1 items-center gap-2" role="status">
          {busy ? <Spinner aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /> : null}
          {busy ? <span className="sr-only">Action running.</span> : null}
          {events.length > 0 ? (
            <ActivityLine className="min-w-0 flex-1" event={displayEvent(events)} />
          ) : (
            <span className="min-w-0 flex-1 truncate font-mono text-faint">No activity yet</span>
          )}
        </span>
        {busy && onCancel ? (
          <Button className="shrink-0" onClick={onCancel} size="sm" variant="ghost">
            Cancel
          </Button>
        ) : null}
        {events.length > 0 ? (
          <Button className="shrink-0" onClick={onClear} size="sm" variant="ghost">
            Clear
          </Button>
        ) : null}
        {toggle}
      </div>
    );
  }

  // Expanded: full scrollback, capped to part of the bottom pane so the dashboard
  // table below stays visible; the list scrolls inside.
  return (
    <div className={cn("flex max-h-[45%] min-h-0 shrink-0 flex-col overflow-hidden border-border border-b bg-card", className)}>
      <div className="flex shrink-0 items-center gap-2 border-border border-b px-4 py-1.5">
        {busy ? <Spinner aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /> : null}
        <span className="sr-only" role="status">
          {busy ? "Action running." : ""}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium text-foreground text-sm">
          Activity{" "}
          <span className="font-normal text-faint text-xs">
            · {events.length} event{events.length === 1 ? "" : "s"}
          </span>
        </span>
        {busy && onCancel ? (
          <Button className="shrink-0" onClick={onCancel} size="sm" variant="ghost">
            Cancel
          </Button>
        ) : null}
        {events.length > 0 ? (
          <Button className="shrink-0" onClick={onClear} size="sm" variant="ghost">
            Clear
          </Button>
        ) : null}
        {toggle}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col bg-background text-xs">
        <div
          className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-4 py-2"
          onScroll={(event) => {
            const el = event.currentTarget;
            const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
            stickToEndRef.current = nearBottom;
            setAtBottom(nearBottom);
          }}
          ref={scrollRef}
        >
          {events.length === 0 ? <span className="font-mono text-faint">No activity yet</span> : null}
          {events.map((event) => (
            // shrink-0: truncate's overflow-hidden lets flex squash lines vertically
            // once the list hits max-h; keep line height and let the container scroll.
            <ActivityLine className="shrink-0" event={event} key={event.id} />
          ))}
        </div>
        {atBottom ? null : (
          <button
            className="absolute bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-border-strong bg-surface-3 px-2.5 py-1 text-muted-foreground shadow-md outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={jumpToLatest}
            type="button"
          >
            <ChevronDownIcon className="size-3.5" />
            New lines
          </button>
        )}
      </div>
    </div>
  );
}
