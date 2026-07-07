import { SelectContent, SelectItem, Select as SelectRoot, SelectTrigger, SelectValue } from "@pg-worktrees/ui/components/select";
import { cn } from "@pg-worktrees/ui/lib/utils";

type Variant = "default" | "inline";

interface SelectProps<T extends string> {
  className?: string;
  disabled?: boolean;
  mono?: boolean;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<{ label: string; value: T }>;
  value: T;
  /** `inline` is a borderless trigger for composing inside a labeled shell. */
  variant?: Variant;
}

/**
 * Options-array convenience wrapper over the compositional shadcn Select parts.
 * Filters Base UI's nullable onValueChange so consumers only ever see a `T`.
 */
export function Select<T extends string>({
  className,
  disabled,
  mono = false,
  onValueChange,
  options,
  value,
  variant = "default",
}: SelectProps<T>) {
  return (
    <SelectRoot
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
        className={cn(
          variant === "inline" && "border-0 bg-transparent px-3 shadow-none dark:bg-transparent dark:hover:bg-transparent",
          mono && "font-mono",
          className
        )}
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
    </SelectRoot>
  );
}
