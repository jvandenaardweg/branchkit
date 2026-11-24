import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@branchkit/ui/components/select";
import type { ControlOption } from "@branchkit/ui/lib/control-option";
import { cn } from "@branchkit/ui/lib/utils";

type Variant = "default" | "inline";

interface SimpleSelectProps<T extends string> {
  /** Label/hint/error wiring (from a LabeledField/SettingRow's useFieldControl) — forwarded to the trigger button. */
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  "aria-required"?: boolean;
  className?: string;
  disabled?: boolean;
  id?: string;
  mono?: boolean;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<ControlOption<T>>;
  value: T;
  /** `inline` is a borderless trigger for composing inside a labeled shell. */
  variant?: Variant;
}

/**
 * Options-array convenience wrapper over the compositional shadcn Select parts.
 * Filters Base UI's nullable onValueChange so consumers only ever see a `T`.
 */
export function SimpleSelect<T extends string>({
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "aria-required": ariaRequired,
  className,
  disabled,
  id,
  mono = false,
  onValueChange,
  options,
  value,
  variant = "default",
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
      <SelectTrigger
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        aria-required={ariaRequired}
        className={cn(
          variant === "inline" && "border-0 bg-transparent px-3 shadow-none dark:bg-transparent dark:hover:bg-transparent",
          mono && "font-mono",
          className
        )}
        id={id}
      >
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
