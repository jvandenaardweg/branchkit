import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ReactElement, ReactNode } from "react";

export const TooltipProvider = BaseTooltip.Provider;

interface TooltipProps {
  /** The trigger element — rendered as-is via the Trigger render prop. */
  children: ReactElement<Record<string, unknown>>;
  /** Explanatory hover content. Truncated-text reveal keeps native `title=` instead. */
  content: ReactNode;
  side?: "bottom" | "left" | "right" | "top";
}

export function Tooltip({ children, content, side = "top" }: TooltipProps) {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} sideOffset={6}>
          <BaseTooltip.Popup className="z-50 max-w-xs rounded-md border border-line bg-panel-2 px-2 py-1 text-text text-xs shadow-md transition-opacity data-[ending-style]:opacity-0 data-[starting-style]:opacity-0">
            {content}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
