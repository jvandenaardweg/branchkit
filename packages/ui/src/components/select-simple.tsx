import { useFieldControl } from "@branchkit/ui/components/labeled-field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@branchkit/ui/components/select";
import type { ControlOption } from "@branchkit/ui/lib/control-option";
import { cn } from "@branchkit/ui/lib/utils";

interface SimpleSelectProps<T extends string> {
  /** For a field that wires itself. Without these, it takes the label, hint and error of the LabeledField or SettingRow around it. */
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
  className,
  disabled,
  mono = false,
  onValueChange,
  options,
  value,
  ...wiring
}: SimpleSelectProps<T>) {
  const field = useFieldControl();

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
      <SelectTrigger {...field} {...wiring} className={cn(mono && "font-mono", className)}>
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
