/**
 * react-hook-form adapters for the closed, controlled design-system primitives.
 *
 * Each is a thin `useController` wrapper generic over the form's field values. The
 * text/select/segmented adapters are **bare**: they render only the control (plus its
 * validation error) and expect a {@link SettingRow} — or a {@link LabeledField} — to supply the
 * label + description. `FormCheckboxField` keeps its own label row (checkbox-left layout).
 * Controlled (not `register`) sidesteps Base UI's uncontrolled edge cases, and the error
 * comes straight from `fieldState.error?.message` — the message produced by the shared zod
 * rules in `@branchkit/core/project-schema`.
 */

import { CheckboxField } from "@branchkit/ui/components/checkbox-field";
import { FieldError } from "@branchkit/ui/components/field";
import { Input } from "@branchkit/ui/components/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@branchkit/ui/components/input-group";
import { useFieldControlContext } from "@branchkit/ui/components/labeled-field";
import { SegmentedControl } from "@branchkit/ui/components/segmented-control";
import { SimpleSelect } from "@branchkit/ui/components/select-simple";
import { Switch } from "@branchkit/ui/components/switch";
import { cn } from "@branchkit/ui/lib/utils";
import { type ComponentProps, type ReactNode, useId } from "react";
import { type Control, type FieldPath, type FieldValues, useController } from "react-hook-form";

/** Props every adapter shares: the form control + the (typed) field path it binds. */
interface FormControlProps<T extends FieldValues> {
  /** Layout-only. */
  className?: string;
  control: Control<T>;
  hint?: ReactNode;
  label: ReactNode;
  name: FieldPath<T>;
}

/** The bare adapters only need the control + field path (the label/description live on the row). */
type BareControlProps<T extends FieldValues> = Pick<FormControlProps<T>, "className" | "control" | "name">;

/**
 * Wires a bare control to the label + hint published by its enclosing {@link LabeledField} /
 * SettingRow (via {@link useFieldControlContext}) and to its own error node: returns the
 * control `id`, `aria-invalid`, and an `aria-describedby` pointing at the hint(s) and — when
 * present — the {@link ControlError}, plus that error's stable id and the label's id (for
 * `aria-labelledby` on non-labelable roots like the segmented control). Every adapter
 * applies the wiring and renders ControlError, whose `role="alert"` announces the message
 * on appearance.
 */
function useControlAria(hasError: boolean): {
  aria: { "aria-describedby"?: string; "aria-invalid"?: true; id?: string };
  errorId: string;
  labelId?: string;
} {
  const ctx = useFieldControlContext();
  const errorId = useId();
  const describedBy = [ctx?.describedBy, hasError ? errorId : null].filter(Boolean).join(" ") || undefined;

  return {
    aria: { "aria-describedby": describedBy, "aria-invalid": hasError || undefined, id: ctx?.controlId },
    errorId,
    labelId: ctx?.labelId,
  };
}

/** Validation message shown directly under a bare control, matching the {@link LabeledField} error style. */
function ControlError({ error, id }: { error?: { message?: string }; id?: string }) {
  return error?.message ? <FieldError className="text-red text-xs" errors={[error]} id={id} /> : null;
}

type FormInputProps<T extends FieldValues> = BareControlProps<T> &
  Pick<ComponentProps<typeof Input>, "disabled" | "mono" | "placeholder" | "readOnly" | "type">;

/** Bare text input bound to a string field — pair with a SettingRow that owns the label + description. */
export function FormInput<T extends FieldValues>({ control, name, className, ...inputProps }: FormInputProps<T>) {
  const { field, fieldState } = useController({ control, name });
  const { aria, errorId } = useControlAria(Boolean(fieldState.error));

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <Input name={field.name} onBlur={field.onBlur} onChange={field.onChange} value={field.value ?? ""} {...aria} {...inputProps} />
      <ControlError error={fieldState.error} id={errorId} />
    </div>
  );
}

type FormPathInputProps<T extends FieldValues> = BareControlProps<T> &
  Pick<ComponentProps<typeof Input>, "placeholder"> & {
    /** Opens the native folder picker and writes the result into the field (or reports an error). */
    onBrowse: () => void | Promise<void>;
  };

/**
 * Bare path input bound to a string field, with an in-field "Browse" button — the same
 * input-group shape as the setup wizard's repo picker, but the text stays editable.
 */
export function FormPathInput<T extends FieldValues>({ control, name, className, onBrowse, ...inputProps }: FormPathInputProps<T>) {
  const { field, fieldState } = useController({ control, name });
  const { aria, errorId } = useControlAria(Boolean(fieldState.error));

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <InputGroup>
        <InputGroupInput
          name={field.name}
          onBlur={field.onBlur}
          onChange={field.onChange}
          value={field.value ?? ""}
          {...aria}
          {...inputProps}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton onClick={() => void onBrowse()}>Browse</InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <ControlError error={fieldState.error} id={errorId} />
    </div>
  );
}

type FormSelectProps<T extends FieldValues, V extends string> = BareControlProps<T> & {
  disabled?: boolean;
  options: ReadonlyArray<{ label: string; value: V }>;
  /** Layout classes forwarded to the trigger itself (e.g. a fixed `w-40`). */
  selectClassName?: string;
};

/** Bare select bound to a string-enum field. */
export function FormSelect<T extends FieldValues, V extends string>({
  control,
  name,
  className,
  disabled,
  options,
  selectClassName,
}: FormSelectProps<T, V>) {
  const { field, fieldState } = useController({ control, name });
  const { aria, errorId } = useControlAria(Boolean(fieldState.error));

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <SimpleSelect
        className={selectClassName}
        disabled={disabled}
        onValueChange={field.onChange}
        options={options}
        value={field.value as V}
        {...aria}
      />
      <ControlError error={fieldState.error} id={errorId} />
    </div>
  );
}

type FormSegmentedControlProps<T extends FieldValues, V extends string> = BareControlProps<T> & {
  options: ReadonlyArray<{ label: ReactNode; value: V }>;
};

/** Bare segmented control bound to a string-enum field. */
export function FormSegmentedControl<T extends FieldValues, V extends string>({
  control,
  name,
  className,
  options,
}: FormSegmentedControlProps<T, V>) {
  const { field, fieldState } = useController({ control, name });
  const { aria, errorId, labelId } = useControlAria(Boolean(fieldState.error));

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <SegmentedControl
        aria-describedby={aria["aria-describedby"]}
        aria-labelledby={labelId}
        id={aria.id}
        onValueChange={field.onChange}
        options={options}
        value={field.value as V}
      />
      <ControlError error={fieldState.error} id={errorId} />
    </div>
  );
}

/** Bare on/off switch bound to a boolean field — pair with a SettingRow that owns the label + description. */
export function FormSwitch<T extends FieldValues>({ control, name, className, disabled }: BareControlProps<T> & { disabled?: boolean }) {
  const { field } = useController({ control, name });
  const { aria } = useControlAria(false);

  return (
    <Switch
      aria-describedby={aria["aria-describedby"]}
      checked={Boolean(field.value)}
      className={className}
      disabled={disabled}
      id={aria.id}
      onCheckedChange={field.onChange}
    />
  );
}

/** Checkbox + label row bound to a boolean field (checkbox-left layout). Errors are rare here, so no Field wrapper. */
export function FormCheckboxField<T extends FieldValues>({
  control,
  name,
  label,
  hint,
  className,
  disabled,
}: FormControlProps<T> & { disabled?: boolean }) {
  const { field } = useController({ control, name });

  return (
    <CheckboxField
      checked={Boolean(field.value)}
      className={className}
      disabled={disabled}
      hint={hint}
      label={label}
      onCheckedChange={field.onChange}
    />
  );
}
