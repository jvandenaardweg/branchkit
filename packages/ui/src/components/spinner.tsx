import { cn } from "@branchkit/ui/lib/utils";
import { Loader2Icon } from "lucide-react";
import type * as React from "react";

/*
 * shadcn (base-nova) spinner with app customizations — do NOT `shadcn add --overwrite`
 * blindly:
 *   - `motion-reduce:animate-none` (belt-and-suspenders with the global reduced-motion rule).
 * The ONE loading indicator: never hand-roll a spinning icon. Size via className
 * (tailwind-merge overrides the default size-4); pass `aria-hidden` when adjacent
 * text or a live region already announces the loading state.
 */
function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  return (
    <Loader2Icon
      aria-label="Loading"
      className={cn("size-4 animate-spin motion-reduce:animate-none", className)}
      data-slot="spinner"
      role="status"
      {...props}
    />
  );
}

export { Spinner };
