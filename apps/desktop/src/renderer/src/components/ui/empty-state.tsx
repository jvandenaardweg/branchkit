import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

interface EmptyStateProps {
  className?: string;
  description?: ReactNode;
  title: ReactNode;
  tone?: "muted" | "red";
  /** `card` wraps the message in a bordered shell (dashboard-style); `plain` centers it bare. */
  variant?: "card" | "plain";
}

export function EmptyState({ className, description, title, tone = "muted", variant = "plain" }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex items-center justify-center text-center text-sm",
        tone === "red" ? "text-red" : "text-muted",
        variant === "card" && "rounded-2xl border border-line border-dashed bg-panel p-8",
        className
      )}
    >
      <div>
        <p>{title}</p>
        {description ? <p className="mt-1 text-xs">{description}</p> : null}
      </div>
    </div>
  );
}
