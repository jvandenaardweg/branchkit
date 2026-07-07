import { FieldDescription, FieldError, FieldLabel, Field as FieldRoot } from "@pg-worktrees/ui/components/field";
import { cn } from "@pg-worktrees/ui/lib/utils";
import { createContext, type ReactNode, useContext, useId } from "react";

/**
 * The label→control wiring a {@link Field} (or a SettingRow) publishes to whatever control
 * it wraps: the generated control `id` (matched by the label's `htmlFor`), the ids of any
 * hint/error text to reference via `aria-describedby`, and whether the field is invalid.
 * A control reads it with {@link useFieldControl} and spreads the result onto itself.
 */
export interface FieldControlContext {
  controlId: string;
  describedBy?: string;
  invalid: boolean;
}

const FieldControlCtx = createContext<FieldControlContext | null>(null);

/** Raw context access (null outside a Field/SettingRow) for controls that compose their own describedBy. */
export function useFieldControlContext(): FieldControlContext | null {
  return useContext(FieldControlCtx);
}

/** Props a plain control spreads to associate itself with its Field's label + hint/error. */
export function useFieldControl(): { "aria-describedby"?: string; "aria-invalid"?: true; id?: string } {
  const ctx = useContext(FieldControlCtx);
  if (!ctx) {
    return {};
  }
  return { "aria-describedby": ctx.describedBy, "aria-invalid": ctx.invalid || undefined, id: ctx.controlId };
}

/** Provider so a container (Field, SettingRow) can publish its wiring to a rendered-elsewhere control. */
export function FieldControlProvider({ children, value }: { children: ReactNode; value: FieldControlContext }) {
  return <FieldControlCtx.Provider value={value}>{children}</FieldControlCtx.Provider>;
}

interface FieldProps {
  children: ReactNode;
  className?: string;
  error?: ReactNode;
  hint?: ReactNode;
  label: ReactNode;
  /** Adds a required marker beside the label and (via context) drives control association only. */
  required?: boolean;
}

/**
 * Labeled form field on the shadcn field parts: label › description › control ›
 * error (the description sits between the label and the control). Generates the
 * control id and publishes it (plus hint/error describedBy + invalid) so a control
 * that calls {@link useFieldControl} is wired to the label and announces its error.
 */
export function Field({ children, className, error, hint, label, required }: FieldProps) {
  const uid = useId();
  const controlId = `${uid}-control`;
  const hintId = `${uid}-hint`;
  const errorId = `${uid}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return (
    <FieldRoot className={cn("gap-1.5", className)} data-invalid={error ? true : undefined}>
      <FieldLabel className="font-medium text-foreground text-sm" htmlFor={controlId}>
        {label}
        {required ? (
          <span aria-hidden className="text-red">
            *
          </span>
        ) : null}
      </FieldLabel>
      {hint ? (
        <FieldDescription className="text-faint text-xs" id={hintId}>
          {hint}
        </FieldDescription>
      ) : null}
      <FieldControlProvider value={{ controlId, describedBy, invalid: Boolean(error) }}>{children}</FieldControlProvider>
      {error ? (
        <FieldError className="text-red text-xs" id={errorId}>
          {error}
        </FieldError>
      ) : null}
    </FieldRoot>
  );
}
