import { TONES } from "@pg-worktrees/ui/components/badge";
import { cn } from "@pg-worktrees/ui/lib/utils";
import { Handle, Position } from "@xyflow/react";
import type { ReactNode } from "react";

interface NodeShellProps {
  accent: "amber" | "green" | "muted" | "purple";
  footer?: ReactNode;
  icon: ReactNode;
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
  default: "border-ring",
  amber: "border-amber-bright",
};

const HIGHLIGHT_BORDER: Record<NonNullable<NodeShellProps["promoteHighlight"]>, string> = {
  amber: "border-amber-bright",
  neutral: "border-ring",
};

export function NodeShell({
  accent,
  footer,
  icon,
  promoteHighlight,
  selected,
  selectedTone = "default",
  subtitle,
  title,
  titleRight,
  width = 260,
}: NodeShellProps) {
  return (
    <div
      className={cn(
        "rounded-xl border bg-surface-2 shadow-lg transition-colors",
        promoteHighlight
          ? HIGHLIGHT_BORDER[promoteHighlight]
          : selected
            ? SELECTED_BORDER[selectedTone]
            : "border-border hover:border-border-strong"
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
        <div className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", TONES[accent])}>{icon}</div>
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
