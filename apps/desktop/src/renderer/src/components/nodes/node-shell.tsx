import { TONES } from "@pg-worktrees/ui/components/badge";
import { cn } from "@pg-worktrees/ui/lib/utils";
import { Handle, Position } from "@xyflow/react";
import type { ReactNode } from "react";

interface NodeShellProps {
  accent: "amber" | "green" | "muted" | "purple";
  footer?: ReactNode;
  icon: ReactNode;
  /** False for the non-selectable summary node: no pointer cursor, no hover feedback. */
  interactive?: boolean;
  /** Promote-flow accent (base node): gold when promotable, neutral gray when blocked. */
  promoteHighlight?: "amber" | "neutral";
  selected?: boolean;
  selectedTone?: "amber" | "default";
  subtitle: ReactNode;
  title: ReactNode;
  titleRight?: ReactNode;
  width?: number;
}

const SELECTED_BORDER: Record<NonNullable<NodeShellProps["selectedTone"]>, string> = {
  default: "border-border-selected",
  amber: "border-amber-bright",
};

const HIGHLIGHT_BORDER: Record<NonNullable<NodeShellProps["promoteHighlight"]>, string> = {
  amber: "border-amber-bright",
  neutral: "border-border-selected",
};

export function NodeShell({
  accent,
  footer,
  icon,
  interactive = true,
  promoteHighlight,
  selected,
  selectedTone = "default",
  subtitle,
  title,
  titleRight,
  width = 260,
}: NodeShellProps) {
  const borderClass = promoteHighlight ? HIGHLIGHT_BORDER[promoteHighlight] : selected ? SELECTED_BORDER[selectedTone] : "border-border";
  return (
    <div
      className={cn(
        "rounded-xl border bg-node shadow-lg transition-all",
        borderClass,
        // Nodes are focusable via React Flow's `nodesFocusable` (the wrapper gets the tab stop and
        // React Flow's own CSS clears its outline), so the focus ring is driven off the wrapper's
        // `.selectable:focus-visible` state — a class with no underscores, so the arbitrary variant's
        // `_`→space rule stays safe. Selected nodes keep their tinted border AND still get a hover cue.
        interactive
          ? cn(
              "cursor-pointer hover:shadow-xl [.selectable:focus-visible_&]:ring-2 [.selectable:focus-visible_&]:ring-ring",
              !(selected || promoteHighlight) && "hover:border-border-strong"
            )
          : "cursor-default"
      )}
      style={{ width }}
    >
      {/* Every handle has an explicit id and every edge references it explicitly (see
          flowEdge()/e-promote in topology-canvas.tsx) so an edge never binds to whichever
          same-type handle registered first. */}
      <Handle className="!border-0 !bg-transparent" id="target-top" position={Position.Top} type="target" />
      <Handle className="!border-0 !bg-transparent" id="source-top" position={Position.Top} type="source" />
      <Handle className="!border-0 !bg-transparent" id="target-bottom" position={Position.Bottom} type="target" />
      <Handle className="!border-0 !bg-transparent" id="source-left" position={Position.Left} type="source" />
      <Handle className="!border-0 !bg-transparent" id="source-right" position={Position.Right} type="source" />
      <Handle className="!border-0 !bg-transparent" id="target-left" position={Position.Left} type="target" />
      <Handle className="!border-0 !bg-transparent" id="target-right" position={Position.Right} type="target" />
      <div className="flex items-center gap-3 px-3.5 py-3">
        <div className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", TONES[accent])}>{icon}</div>
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium text-foreground text-sm">{title}</div>
          <div className="truncate text-muted-foreground text-xs">{subtitle}</div>
        </div>
        {titleRight}
      </div>
      {footer ? (
        <div className="flex items-center gap-3 border-border border-t px-3.5 py-2 font-mono text-[11px] text-muted-foreground">
          {footer}
        </div>
      ) : null}
      <Handle className="!border-0 !bg-transparent" id="source-bottom" position={Position.Bottom} type="source" />
    </div>
  );
}
