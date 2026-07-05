import { Field as BaseField } from "@base-ui/react/field";
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

interface FieldProps {
  children: ReactNode;
  className?: string;
  error?: ReactNode;
  hint?: ReactNode;
  label: ReactNode;
}

/**
 * Labeled form field: label › description › control › error (the description sits
 * between the label and the control), with id/aria wiring handled by Base UI (the
 * control auto-registers when it's a ui/Input, Select, or Checkbox).
 */
export function Field({ children, className, error, hint, label }: FieldProps) {
  return (
    <BaseField.Root className={cn("flex flex-col gap-1.5", className)} invalid={Boolean(error)}>
      <BaseField.Label className="font-medium text-sm text-text">{label}</BaseField.Label>
      {hint ? <BaseField.Description className="text-faint text-xs">{hint}</BaseField.Description> : null}
      {children}
      {error ? (
        <BaseField.Error className="text-red text-xs" match>
          {error}
        </BaseField.Error>
      ) : null}
    </BaseField.Root>
  );
}
