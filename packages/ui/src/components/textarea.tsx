import { useFieldControl } from "@branchkit/ui/components/labeled-field";
import { cn } from "@branchkit/ui/lib/utils";
import type * as React from "react";

/*
 * App customization (keep when re-running `shadcn add textarea`): focus shows a
 * neutral border (border-ring) only — no ring glow — matching Input. Consumes the
 * enclosing Field/SettingRow's label wiring (id/aria) automatically; explicit props win.
 */
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  const fieldAria = useFieldControl();
  return (
    <textarea
      {...fieldAria}
      className={cn(
        "field-sizing-content flex min-h-16 w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 dark:disabled:bg-input/80",
        className
      )}
      data-slot="textarea"
      {...props}
    />
  );
}

export { Textarea };
