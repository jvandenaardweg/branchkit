import { Badge } from "@pg-worktrees/ui/components/badge";
import { Button } from "@pg-worktrees/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@pg-worktrees/ui/components/popover";
import type { ActionKind, ActionRequest, OrphanNode } from "@shared/domain";

import { OrphansDetail } from "./detail/orphans-detail";
import { UnlinkIcon } from "./icons";

/**
 * Header entry point to orphaned-database cleanup: a count button that opens the full
 * {@link OrphansDetail} (sweep / drop / protect) in a popover anchored below it, so the list is
 * reachable without scrolling to the bottom of the worktrees table. The popover body scrolls when
 * there are more orphans than fit. Rendered only when orphans exist — the caller gates on the count.
 */
export function OrphansButton({
  busy,
  onAction,
  onSetProtected,
  orphans,
  reachable,
}: {
  busy: ActionKind | null;
  onAction: (request: ActionRequest) => void;
  onSetProtected: (dbName: string, value: boolean) => void;
  orphans: OrphanNode[];
  reachable: boolean;
}) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button size="xs" variant="outline">
            <UnlinkIcon data-icon="inline-start" />
            Orphaned
            <Badge size="count" tone="amber">
              {orphans.length}
            </Badge>
          </Button>
        }
      />
      <PopoverContent align="end" className="max-h-[min(70vh,32rem)] w-80 overflow-y-auto p-4">
        <OrphansDetail busy={busy} onAction={onAction} onSetProtected={onSetProtected} orphans={orphans} reachable={reachable} />
      </PopoverContent>
    </Popover>
  );
}
