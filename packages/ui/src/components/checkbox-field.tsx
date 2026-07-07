import { Checkbox } from "@pg-worktrees/ui/components/checkbox";
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from "@pg-worktrees/ui/components/field";
import { cn } from "@pg-worktrees/ui/lib/utils";
import type { ReactNode } from "react";

interface CheckboxFieldProps {
  checked: boolean;
  className?: string;
  disabled?: boolean;
  hint?: ReactNode;
  label: ReactNode;
  onCheckedChange: (checked: boolean) => void;
}

/** Checkbox with a label (and optional hint) laid out as one clickable row, on the shadcn Field horizontal parts. */
export function CheckboxField({ checked, className, disabled, hint, label, onCheckedChange }: CheckboxFieldProps) {
  return (
    <FieldLabel className={cn("items-start font-normal", className)}>
      <Field className="items-start gap-2" orientation="horizontal">
        <Checkbox checked={checked} className="mt-0.5" disabled={disabled} onCheckedChange={onCheckedChange} />
        <FieldContent>
          <FieldTitle className="font-medium text-foreground text-sm">{label}</FieldTitle>
          {hint ? <FieldDescription className="text-faint text-xs">{hint}</FieldDescription> : null}
        </FieldContent>
      </Field>
    </FieldLabel>
  );
}
