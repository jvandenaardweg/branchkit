import { cn } from "@branchkit/ui/lib/utils";

import type { SidebarWorktreeItem } from "../lib/sidebar-worktrees";
import { StatusDot } from "./status-pill";

/**
 * The active project's worktree rows, rendered directly under its sidebar entry as a
 * thread line. Purely presentational: items arrive fully computed
 * (`lib/sidebar-worktrees.ts`), selection is the routed `?sel` param. No creation
 * affordance by design — worktrees are discovered from git, never created here.
 */
export function SidebarWorktreeList({
  items,
  onSelect,
  selectedPath,
}: {
  /** null while the graph is loading (skeleton); [] renders the empty line. */
  items: SidebarWorktreeItem[] | null;
  onSelect: (path: string) => void;
  selectedPath: string | null;
}) {
  if (items === null) {
    return <SidebarWorktreesSkeleton />;
  }

  return (
    <div className="mt-0.5 mb-1 ml-3.5 flex flex-col gap-0.5 border-border border-l pl-1.5">
      {items.length === 0 ? <p className="px-2 py-1 text-faint text-xs">No worktrees</p> : null}
      {items.map((item) => (
        <SidebarWorktreeRow item={item} key={item.path} onSelect={onSelect} selected={item.path === selectedPath} />
      ))}
    </div>
  );
}

function SidebarWorktreeRow({
  item,
  onSelect,
  selected,
}: {
  item: SidebarWorktreeItem;
  onSelect: (path: string) => void;
  selected: boolean;
}) {
  return (
    <button
      aria-current={selected ? "true" : undefined}
      className={cn(
        "flex min-w-0 cursor-pointer flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        // Selected reads brighter than the hover fill, matching the project rows above.
        selected ? "bg-surface-3" : "hover:bg-surface-2"
      )}
      onClick={() => onSelect(item.path)}
      title={item.title}
      type="button"
    >
      <span className="flex min-w-0 items-center gap-2">
        <StatusDot title={item.dot.title} tone={item.dot.tone} />
        <span className={cn("min-w-0 flex-1 truncate text-sm", selected ? "text-foreground" : "text-muted-foreground")}>{item.title}</span>
        {item.shortcutHint ? (
          <kbd className={cn("shrink-0 font-mono text-[10px]", selected ? "text-muted-foreground" : "text-faint")}>{item.shortcutHint}</kbd>
        ) : null}
      </span>
      <span className={cn("truncate pl-4 text-xs tabular-nums", item.gitStats.tone === "muted" ? "text-muted-foreground" : "text-faint")}>
        {item.gitStats.label}
      </span>
    </button>
  );
}

function SidebarWorktreesSkeleton() {
  return (
    <div
      aria-busy="true"
      className="mt-0.5 mb-1 ml-3.5 flex animate-pulse flex-col gap-0.5 border-border border-l pl-1.5 motion-reduce:animate-none"
      role="status"
    >
      <span className="sr-only">Loading worktrees…</span>
      {[0, 1].map((row) => (
        <div className="flex flex-col gap-1.5 px-2 py-2" key={row}>
          <div className="h-3 w-28 rounded bg-surface-2" />
          <div className="ml-4 h-2.5 w-16 rounded bg-surface-2" />
        </div>
      ))}
    </div>
  );
}
