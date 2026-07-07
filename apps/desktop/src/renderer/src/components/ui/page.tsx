import { cn } from "@pg-worktrees/ui/lib/utils";
import type { ReactNode } from "react";

/** Scrolling settings-style screen shell: full-height scroll + centered column. */
export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className={cn("mx-auto flex max-w-2xl flex-col gap-5 p-8", className)}>{children}</div>
    </div>
  );
}
