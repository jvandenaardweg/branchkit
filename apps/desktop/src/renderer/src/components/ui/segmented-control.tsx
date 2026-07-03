import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

interface SegmentedControlProps<T extends string> {
  className?: string;
  /** Rendered inside the shell before the options (e.g. a "Show" label cell). */
  leading?: ReactNode;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<{ label: ReactNode; value: T }>;
  value: T;
}

export function SegmentedControl<T extends string>({ className, leading, onValueChange, options, value }: SegmentedControlProps<T>) {
  return (
    <div className={cn("flex h-8 w-fit items-stretch overflow-hidden rounded-lg border border-line bg-panel-2 text-xs", className)}>
      {leading ? <span className="flex items-center border-line border-r px-3 text-muted">{leading}</span> : null}
      {options.map((option) => (
        <button
          className={cn("flex items-center px-3", option.value === value ? "bg-panel-3 text-text" : "text-muted hover:text-text")}
          key={option.value}
          onClick={option.value === value ? undefined : () => onValueChange(option.value)}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
