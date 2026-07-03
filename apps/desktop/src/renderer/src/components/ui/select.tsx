import { Select as BaseSelect } from "@base-ui/react/select";
import { cn } from "../../lib/cn";
import { CheckIcon, ChevronDownIcon } from "../icons";

type Variant = "default" | "inline";

const TRIGGERS: Record<Variant, string> = {
  default:
    "flex items-center justify-between gap-1 rounded-md border border-line bg-panel px-2.5 py-1.5 text-text text-xs outline-none focus:border-line-selected disabled:cursor-not-allowed disabled:opacity-40",
  inline: "flex items-center gap-1 bg-transparent py-1.5 pr-3 pl-3 text-text text-xs outline-none",
};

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

export function Select<T extends string>({
  className,
  disabled,
  mono = true,
  onValueChange,
  options,
  value,
  variant = "default",
}: SelectProps<T>) {
  return (
    <BaseSelect.Root
      disabled={disabled}
      items={options}
      onValueChange={(next) => {
        if (next !== null) {
          onValueChange(next);
        }
      }}
      value={value}
    >
      <BaseSelect.Trigger className={cn(TRIGGERS[variant], mono && "font-mono", className)}>
        <BaseSelect.Value />
        <BaseSelect.Icon className="flex">
          <ChevronDownIcon className="size-4 text-muted" />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner className="z-50 outline-none" sideOffset={4}>
          <BaseSelect.Popup className="min-w-[var(--anchor-width)] rounded-md border border-line bg-panel-2 py-1 shadow-lg outline-none transition-[opacity,transform] data-[ending-style]:scale-95 data-[starting-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0">
            {options.map((option) => (
              <BaseSelect.Item
                className="grid cursor-default grid-cols-[1rem_1fr] items-center gap-1.5 px-2 py-1.5 text-muted text-xs outline-none data-[highlighted]:bg-panel-3 data-[highlighted]:text-text data-[selected]:text-text"
                key={option.value}
                value={option.value}
              >
                <BaseSelect.ItemIndicator className="col-start-1 flex">
                  <CheckIcon className="size-3" />
                </BaseSelect.ItemIndicator>
                <BaseSelect.ItemText className={cn("col-start-2", mono && "font-mono")}>{option.label}</BaseSelect.ItemText>
              </BaseSelect.Item>
            ))}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
