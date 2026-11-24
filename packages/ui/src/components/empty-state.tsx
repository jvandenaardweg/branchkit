import type { Tone } from "@branchkit/ui/components/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@branchkit/ui/components/empty";
import { cn } from "@branchkit/ui/lib/utils";
import type { ReactNode } from "react";

interface EmptyStateProps {
  className?: string;
  description?: ReactNode;
  title: ReactNode;
  tone?: Extract<Tone, "muted" | "red">;
  /** `card` wraps the message in a bordered shell (dashboard-style); `plain` centers it bare. */
  variant?: "card" | "plain";
}

/** Centered empty-state message on the shadcn Empty parts. */
export function EmptyState({ className, description, title, tone = "muted", variant = "plain" }: EmptyStateProps) {
  return (
    <Empty
      className={cn(
        "gap-1",
        tone === "red" ? "text-red" : "text-muted-foreground",
        variant === "card" ? "rounded-2xl border border-border border-dashed bg-card p-8" : "p-0",
        className
      )}
    >
      <EmptyHeader className="gap-1">
        <EmptyTitle className="font-normal text-current text-sm tracking-normal">{title}</EmptyTitle>
        {description ? <EmptyDescription className="text-current text-xs leading-normal">{description}</EmptyDescription> : null}
      </EmptyHeader>
    </Empty>
  );
}
