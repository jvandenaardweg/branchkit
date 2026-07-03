import { Menu as BaseMenu } from "@base-ui/react/menu";
import type { ReactElement, ReactNode } from "react";
import { cn } from "../../lib/cn";

type ItemVariant = "default" | "destructive";

const ITEMS: Record<ItemVariant, string> = {
  default: "text-muted data-[highlighted]:bg-panel-3 data-[highlighted]:text-text",
  destructive: "text-red data-[highlighted]:bg-red-soft",
};

interface MenuProps {
  align?: "end" | "start";
  children: ReactNode;
  /** The trigger element — rendered as-is via the Trigger render prop. */
  trigger: ReactElement<Record<string, unknown>>;
}

/** Dropdown menu for rare/secondary actions (e.g. a `⋯` header button). */
export function Menu({ align = "end", children, trigger }: MenuProps) {
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner align={align} className="z-50 outline-none" sideOffset={4}>
          <BaseMenu.Popup className="min-w-40 rounded-md border border-line bg-panel-2 py-1 shadow-lg outline-none transition-[opacity,transform] data-[ending-style]:scale-95 data-[starting-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0">
            {children}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

export function MenuItem({
  children,
  disabled,
  onClick,
  variant = "default",
}: {
  children: ReactNode;
  disabled?: boolean;
  onClick: () => void;
  variant?: ItemVariant;
}) {
  return (
    <BaseMenu.Item
      className={cn("flex cursor-default items-center gap-2 px-2 py-1.5 text-xs outline-none data-[disabled]:opacity-40", ITEMS[variant])}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </BaseMenu.Item>
  );
}

export function MenuSeparator() {
  return <BaseMenu.Separator className="mx-2 my-1 h-px bg-line" />;
}
