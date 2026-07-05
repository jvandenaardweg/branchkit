/**
 * react-hook-form adapters for the closed, controlled design-system primitives.
 *
 * Each is a thin `useController` wrapper generic over the form's field values: it owns
 * the {@link Field} (label / hint / error) and binds the primitive's controlled props to
 * the RHF field. Controlled (not `register`) sidesteps Base UI's uncontrolled edge cases,
 * and the error comes straight from `fieldState.error?.message` — which for our schema is
 * the message produced by the shared zod rules in `@pg-worktrees/core/project-schema`.
 */
import type { ComponentProps, ReactNode } from "react";
import { type Control, type FieldPath, type FieldValues, useController } from "react-hook-form";
import { CheckboxField } from "./checkbox";
import { Field } from "./field";
import { Input } from "./input";
import { SegmentedControl } from "./segmented-control";
import { Select } from "./select";

/** Props every adapter shares: the form control + the (typed) field path it binds. */
interface FormControlProps<T extends FieldValues> {
  /** Layout-only, forwarded to the wrapping Field. */
  className?: string;
  control: Control<T>;
  hint?: ReactNode;
  label: ReactNode;
  name: FieldPath<T>;
}

type FormTextFieldProps<T extends FieldValues> = FormControlProps<T> &
  Pick<ComponentProps<typeof Input>, "disabled" | "mono" | "placeholder" | "readOnly" | "type">;

/** Text input bound to a string field. */
export function FormTextField<T extends FieldValues>({ control, name, label, hint, className, ...inputProps }: FormTextFieldProps<T>) {
  const { field, fieldState } = useController({ control, name });
  return (
    <Field className={className} error={fieldState.error?.message} hint={hint} label={label}>
      <Input name={field.name} onBlur={field.onBlur} onChange={field.onChange} value={field.value ?? ""} {...inputProps} />
    </Field>
  );
}

type FormSelectProps<T extends FieldValues, V extends string> = FormControlProps<T> & {
  disabled?: boolean;
  options: ReadonlyArray<{ label: string; value: V }>;
};

/** Select bound to a string-enum field. */
export function FormSelect<T extends FieldValues, V extends string>({
  control,
  name,
  label,
  hint,
  className,
  disabled,
  options,
}: FormSelectProps<T, V>) {
  const { field, fieldState } = useController({ control, name });
  return (
    <Field className={className} error={fieldState.error?.message} hint={hint} label={label}>
      <Select disabled={disabled} onValueChange={field.onChange} options={options} value={field.value as V} />
    </Field>
  );
}

/** Checkbox + label row bound to a boolean field. Errors are rare here, so no Field wrapper. */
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

type FormSegmentedControlProps<T extends FieldValues, V extends string> = FormControlProps<T> & {
  options: ReadonlyArray<{ label: ReactNode; value: V }>;
};

/** Segmented control bound to a string-enum field. */
export function FormSegmentedControl<T extends FieldValues, V extends string>({
  control,
  name,
  label,
  hint,
  className,
  options,
}: FormSegmentedControlProps<T, V>) {
  const { field, fieldState } = useController({ control, name });
  return (
    <Field className={className} error={fieldState.error?.message} hint={hint} label={label}>
      <SegmentedControl onValueChange={field.onChange} options={options} value={field.value as V} />
    </Field>
  );
}
