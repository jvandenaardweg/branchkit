import { Handle, Position } from "@xyflow/react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

interface NodeShellProps {
  accent: "amber" | "green" | "muted" | "purple";
  footer?: ReactNode;
  icon: ReactNode;
  /** Amber border when this node is the promote target (worktree with DB selected). */
  promoteHighlight?: boolean;
  selected?: boolean;
  /** Border color when selected. "amber" matches the promote flow highlight. */
  selectedTone?: "amber" | "default";
  subtitle: ReactNode;
  title: ReactNode;
  titleRight?: ReactNode;
  width?: number;
}

const ACCENT_CHIP: Record<NodeShellProps["accent"], string> = {
  green: "bg-green-soft text-green",
  purple: "bg-purple-soft text-purple",
  amber: "bg-amber-soft text-amber",
  muted: "bg-panel-3 text-muted",
};

const SELECTED_BORDER: Record<NonNullable<NodeShellProps["selectedTone"]>, string> = {
  default: "border-line-selected",
  amber: "border-amber-bright",
};

export function NodeShell({
  accent,
  footer,
  icon,
  promoteHighlight = false,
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
        "rounded-xl border bg-panel-2 shadow-lg transition-colors",
        promoteHighlight ? "border-amber-bright" : selected ? SELECTED_BORDER[selectedTone] : "border-line hover:border-line-strong"
      )}
      style={{ width }}
    >
      {/* Every handle below has an explicit id and every edge references it explicitly
          (see flowEdge() / e-promote in topology-canvas.tsx). With more than one handle
          of the same type on a node, an edge that omits sourceHandle/targetHandle binds
          to whichever handle registered first — not necessarily the one you want — so
          we never rely on that implicit default here. */}
      <Handle className="!border-0 !bg-transparent" id="target-top" position={Position.Top} type="target" />
      {/* Dedicated reverse-flow handles for the promote edge (worktree -> base), which
          runs opposite the default top-in/bottom-out direction. Without these the edge
          would have to loop around both nodes to reach the only target/source handle. */}
      <Handle className="!border-0 !bg-transparent" id="source-top" position={Position.Top} type="source" />
      <Handle className="!border-0 !bg-transparent" id="target-bottom" position={Position.Bottom} type="target" />
      {/* Dedicated horizontal handles for same-row side attachments (e.g. base -> backups)
          and for routing edges around a node that sits directly between two others
          (e.g. promote bowing around the snapshot node instead of through its column). */}
      <Handle className="!border-0 !bg-transparent" id="source-left" position={Position.Left} type="source" />
      <Handle className="!border-0 !bg-transparent" id="source-right" position={Position.Right} type="source" />
      <Handle className="!border-0 !bg-transparent" id="target-left" position={Position.Left} type="target" />
      <Handle className="!border-0 !bg-transparent" id="target-right" position={Position.Right} type="target" />
      <div className="flex items-center gap-3 px-3.5 py-3">
        <div className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", ACCENT_CHIP[accent])}>{icon}</div>
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium text-sm text-text">{title}</div>
          <div className="truncate text-muted text-xs">{subtitle}</div>
        </div>
        {titleRight}
      </div>
      {footer ? (
        <div className="flex items-center gap-3 border-line border-t px-3.5 py-2 font-mono text-[11px] text-muted">{footer}</div>
      ) : null}
      <Handle className="!border-0 !bg-transparent" id="source-bottom" position={Position.Bottom} type="source" />
    </div>
  );
}
