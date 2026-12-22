import { ToggleGroup, ToggleGroupItem } from "@branchkit/ui/components/toggle-group";
import type { ControlOption } from "@branchkit/ui/lib/control-option";
import { cn } from "@branchkit/ui/lib/utils";
import type { ReactNode } from "react";

interface SegmentedControlProps<T extends string> {
  /** Label/hint wiring (from a LabeledField/SettingRow) — the root is a non-labelable group, so name it via aria-labelledby. */
  "aria-describedby"?: string;
  "aria-labelledby"?: string;
  className?: string;
  id?: string;
  /** Rendered inside the shell before the options (e.g. a "Show" label cell). */
  leading?: ReactNode;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<ControlOption<T, ReactNode>>;
  value: T;
}

/**
 * Single-select segmented control on the shadcn ToggleGroup. Base UI deselects
 * an active item when clicked again — the wrapper swallows the resulting empty
 * value so consumers always hold a valid `T`.
 */
export function SegmentedControl<T extends string>({
  "aria-describedby": ariaDescribedBy,
  "aria-labelledby": ariaLabelledBy,
  className,
  id,
  leading,
  onValueChange,
  options,
  value,
}: SegmentedControlProps<T>) {
  return (
    <ToggleGroup
      aria-describedby={ariaDescribedBy}
      aria-labelledby={ariaLabelledBy}
      className={cn("h-8 w-fit items-stretch overflow-hidden rounded-lg border border-border bg-input/30 text-xs", className)}
      id={id}
      onValueChange={(next) => {
        const selected = next[0];
        if (selected !== undefined && selected !== value) {
          onValueChange(selected as T);
        }
      }}
      spacing={0}
      value={[value]}
    >
      {leading ? <span className="flex items-center border-border border-r px-3 text-muted-foreground">{leading}</span> : null}
      {options.map((option) => (
        <ToggleGroupItem
          className="flex h-auto items-center rounded-none px-3 text-muted-foreground text-xs hover:bg-transparent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset aria-pressed:bg-surface-3 aria-pressed:text-foreground"
          key={option.value}
          value={option.value}
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
