import { cn } from "@pg-worktrees/ui/lib/utils";
import type { ReactNode } from "react";

interface SectionHeaderProps {
  /** Rendered right of the title block (e.g. a tab strip). */
  actions?: ReactNode;
  align?: "center" | "start";
  className?: string;
  description?: ReactNode;
  title: ReactNode;
}

/** Screen-level heading: h1 + optional description + optional actions row. */
export function SectionHeader({ actions, align = "start", className, description, title }: SectionHeaderProps) {
  const block = (
    <div className={align === "center" ? "text-center" : undefined}>
      <h1 className="font-semibold text-foreground text-lg">{title}</h1>
      {description ? <p className="mt-1 text-muted-foreground text-sm">{description}</p> : null}
    </div>
  );
  if (!actions) {
    return <div className={className}>{block}</div>;
  }
  return (
    <div className={cn("flex items-start justify-between gap-4", className)}>
      {block}
      {actions}
    </div>
  );
}

/** Panel-level heading (h2), shared by detail-panel sections and the gallery. */
export function SectionTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cn("mb-1 font-medium text-foreground text-sm", className)}>{children}</h2>;
}
