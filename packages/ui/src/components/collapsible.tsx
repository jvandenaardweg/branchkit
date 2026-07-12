import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible";
import { ChevronDownIcon } from "lucide-react";
import type * as React from "react";

function CollapsibleRoot({ ...props }: CollapsiblePrimitive.Root.Props) {
  return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />;
}

function CollapsibleTrigger({ ...props }: CollapsiblePrimitive.Trigger.Props) {
  return <CollapsiblePrimitive.Trigger data-slot="collapsible-trigger" {...props} />;
}

function CollapsibleContent({ ...props }: CollapsiblePrimitive.Panel.Props) {
  return <CollapsiblePrimitive.Panel data-slot="collapsible-content" {...props} />;
}

/*
 * App customization (keep when re-running `shadcn add collapsible`): the upstream
 * Root is exported as CollapsibleRoot; `Collapsible` is the app's labeled disclosure
 * for secondary detail (e.g. provenance history in a detail pane). `onOpenChange`
 * passes through to the Base UI Root so consumers can lazy-load on first expand.
 */
function Collapsible({
  children,
  defaultOpen,
  label,
  onOpenChange,
}: {
  children: React.ReactNode;
  defaultOpen?: boolean;
  label: React.ReactNode;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <CollapsibleRoot className="flex flex-col" defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
      <CollapsibleTrigger className="group flex cursor-pointer items-center gap-1 text-faint text-xs outline-none hover:text-muted-foreground">
        <ChevronDownIcon className="size-3 shrink-0 -rotate-90 transition-transform group-data-[panel-open]:rotate-0" />
        {label}
      </CollapsibleTrigger>
      <CollapsibleContent className="h-[var(--collapsible-panel-height)] overflow-hidden transition-[height] duration-150 data-[ending-style]:h-0 data-[starting-style]:h-0">
        {/* Padding lives on this inner div — padding on the Panel breaks the measured height. */}
        <div className="flex flex-col gap-2 pt-2">{children}</div>
      </CollapsibleContent>
    </CollapsibleRoot>
  );
}

export { Collapsible, CollapsibleContent, CollapsibleRoot, CollapsibleTrigger };
