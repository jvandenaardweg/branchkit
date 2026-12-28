import { FIELD_CONTROL_CLASSES } from "@branchkit/ui/components/input";
import { useFieldControl } from "@branchkit/ui/components/labeled-field";
import { cn } from "@branchkit/ui/lib/utils";
import type * as React from "react";

/*
 * App customization (keep when re-running `shadcn add textarea`): focus shows a
 * neutral border (border-ring) only — no ring glow — matching Input. Consumes the
 * enclosing LabeledField/SettingRow's label wiring (id/aria) automatically; explicit props win.
 * Border/focus/invalid classes come from Input's FIELD_CONTROL_CLASSES.
 */
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  const fieldAria = useFieldControl();

  return (
    <textarea
      {...fieldAria}
      className={cn("field-sizing-content flex min-h-16 w-full py-2", FIELD_CONTROL_CLASSES, className)}
      data-slot="textarea"
      {...props}
    />
  );
}

export { Textarea };
