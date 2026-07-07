import { FieldDescription, FieldError, FieldLabel, Field as FieldRoot } from "@pg-worktrees/ui/components/field";
import { cn } from "@pg-worktrees/ui/lib/utils";
import type { ReactNode } from "react";

interface FieldProps {
  children: ReactNode;
  className?: string;
  error?: ReactNode;
  hint?: ReactNode;
  label: ReactNode;
}

/**
 * Labeled form field on the shadcn field parts: label › description › control ›
 * error (the description sits between the label and the control).
 */
export function Field({ children, className, error, hint, label }: FieldProps) {
  return (
    <FieldRoot className={cn("gap-1.5", className)} data-invalid={error ? true : undefined}>
      <FieldLabel className="font-medium text-foreground text-sm">{label}</FieldLabel>
      {hint ? <FieldDescription className="text-faint text-xs">{hint}</FieldDescription> : null}
      {children}
      {error ? <FieldError className="text-red text-xs">{error}</FieldError> : null}
    </FieldRoot>
  );
}
