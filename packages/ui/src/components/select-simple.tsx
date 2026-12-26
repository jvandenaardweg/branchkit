import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@branchkit/ui/components/select";
import type { ControlOption } from "@branchkit/ui/lib/control-option";
import { cn } from "@branchkit/ui/lib/utils";

interface SimpleSelectProps<T extends string> {
  /** Label/hint/error wiring (from a LabeledField/SettingRow's useFieldControl) — forwarded to the trigger button. */
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  className?: string;
  disabled?: boolean;
  id?: string;
  mono?: boolean;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<ControlOption<T>>;
  value: T;
}

/**
 * Options-array convenience wrapper over the compositional shadcn Select parts.
 * Filters Base UI's nullable onValueChange so consumers only ever see a `T`.
 */
export function SimpleSelect<T extends string>({
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  className,
  disabled,
  id,
  mono = false,
  onValueChange,
  options,
  value,
}: SimpleSelectProps<T>) {
  return (
    <Select
      disabled={disabled}
      items={options}
      onValueChange={(next) => {
        if (next !== null) {
          onValueChange(next as T);
        }
      }}
      value={value}
    >
      <SelectTrigger aria-describedby={ariaDescribedBy} aria-invalid={ariaInvalid} className={cn(mono && "font-mono", className)} id={id}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            <span className={mono ? "font-mono" : undefined}>{option.label}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
