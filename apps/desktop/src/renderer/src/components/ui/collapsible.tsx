import { Collapsible as BaseCollapsible } from "@base-ui/react/collapsible";
import type { ReactNode } from "react";
import { ChevronDownIcon } from "../icons";

/** Labeled disclosure for secondary detail (e.g. provenance history in a detail pane). */
export function Collapsible({ children, defaultOpen, label }: { children: ReactNode; defaultOpen?: boolean; label: ReactNode }) {
  return (
    <BaseCollapsible.Root className="flex flex-col" defaultOpen={defaultOpen}>
      <BaseCollapsible.Trigger className="group flex cursor-pointer items-center gap-1 text-faint text-xs outline-none hover:text-muted">
        <ChevronDownIcon className="size-3 shrink-0 -rotate-90 transition-transform group-data-[panel-open]:rotate-0" />
        {label}
      </BaseCollapsible.Trigger>
      <BaseCollapsible.Panel className="h-[var(--collapsible-panel-height)] overflow-hidden transition-[height] duration-150 data-[ending-style]:h-0 data-[starting-style]:h-0">
        {/* Padding lives on this inner div — padding on the Panel breaks the measured height. */}
        <div className="flex flex-col gap-2 pt-2">{children}</div>
      </BaseCollapsible.Panel>
    </BaseCollapsible.Root>
  );
}
