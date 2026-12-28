import { Input as InputPrimitive } from "@base-ui/react/input";
import { useFieldControl } from "@branchkit/ui/components/labeled-field";
import { cn } from "@branchkit/ui/lib/utils";
import type * as React from "react";

/** Border/focus/disabled/invalid treatment shared by Input and Textarea. */
export const FIELD_CONTROL_CLASSES =
  "rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 dark:disabled:bg-input/80";

/*
 * App customization (keep when re-running `shadcn add input`): `mono` opts into
 * the mono font for technical values (identifiers, paths). Focus shows a neutral
 * border (border-ring) only — no ring glow, and never a status color. Consumes the
 * enclosing LabeledField/SettingRow's label wiring (id/aria) automatically; explicit props win.
 * The shared border/focus/invalid classes live in FIELD_CONTROL_CLASSES (also used by Textarea).
 */
function Input({ className, mono = false, type, ...props }: React.ComponentProps<"input"> & { mono?: boolean }) {
  const fieldAria = useFieldControl();

  return (
    <InputPrimitive
      {...fieldAria}
      className={cn(
        "h-8 w-full min-w-0 py-1 file:inline-flex file:h-6 file:border-0 file:bg-transparent file:font-medium file:text-foreground file:text-sm disabled:pointer-events-none",
        FIELD_CONTROL_CLASSES,
        mono && "font-mono",
        className
      )}
      data-slot="input"
      type={type}
      {...props}
    />
  );
}

export { Input };
