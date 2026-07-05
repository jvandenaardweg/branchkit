import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";
import { CheckIcon } from "../icons";

interface CheckboxProps {
  checked: boolean;
  className?: string;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}

export function Checkbox({ checked, className, disabled, onCheckedChange }: CheckboxProps) {
  return (
    <BaseCheckbox.Root
      checked={checked}
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded border border-line bg-panel outline-none transition-colors focus-visible:border-line-selected data-[checked]:border-green data-[checked]:bg-green data-[disabled]:opacity-40",
        className
      )}
      disabled={disabled}
      onCheckedChange={onCheckedChange}
    >
      <BaseCheckbox.Indicator className="text-black data-[unchecked]:hidden">
        <CheckIcon className="size-3" />
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
}

interface CheckboxFieldProps extends CheckboxProps {
  hint?: ReactNode;
  label: ReactNode;
}

/** Checkbox with a label (and optional hint) laid out as one clickable row. */
export function CheckboxField({ className, hint, label, ...checkbox }: CheckboxFieldProps) {
  return (
    // The Base UI checkbox renders a <button>, a labelable element the wrapping
    // label activates; the rule only recognizes native inputs.
    // biome-ignore lint/a11y/noLabelWithoutControl: control is the Base UI checkbox button
    <label className={cn("flex items-start gap-2", className)}>
      <Checkbox {...checkbox} className="mt-0.5" />
      <span className="flex flex-col gap-0.5">
        <span className="font-medium text-sm text-text">{label}</span>
        {hint ? <span className="text-faint text-xs">{hint}</span> : null}
      </span>
    </label>
  );
}
