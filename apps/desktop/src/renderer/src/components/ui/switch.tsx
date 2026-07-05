import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { cn } from "../../lib/cn";

interface SwitchProps {
  checked: boolean;
  className?: string;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}

/** On/off toggle for a persistent boolean preference (green when on). Neutral focus ring, like the other controls. */
export function Switch({ checked, className, disabled, onCheckedChange }: SwitchProps) {
  return (
    <BaseSwitch.Root
      checked={checked}
      className={cn(
        "inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-line bg-panel-3 outline-none transition-colors focus-visible:border-line-selected data-[checked]:border-green data-[checked]:bg-green data-[disabled]:opacity-40",
        className
      )}
      disabled={disabled}
      onCheckedChange={onCheckedChange}
    >
      <BaseSwitch.Thumb className="size-4 translate-x-0.5 rounded-full bg-white shadow-sm transition-transform data-[checked]:translate-x-4" />
    </BaseSwitch.Root>
  );
}
