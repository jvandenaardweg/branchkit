import type { ActionKind, ActionRequest, NamingSettings, TopologyGraph } from "@shared/domain";
import type { ReactNode } from "react";
import { memo } from "react";
import type { ActivityEntry } from "../hooks/use-action-runner";
import { BaseLikeDetail } from "./detail/base-detail";
import { OrphansDetail } from "./detail/orphans-detail";
import { SnapshotRunDetail } from "./detail/snapshot-run-detail";
import { WorktreeDetail } from "./detail/worktree-detail";
import type { SelectionId } from "./topology-canvas";
import { Button } from "./ui/button";

interface DetailPanelProps {
  busy: ActionKind | null;
  /** This window's streamed action log — the snapshot detail tails it while it owns the rebuild. */
  events: ActivityEntry[];
  graph: TopologyGraph;
  naming: NamingSettings;
  onAction: (request: ActionRequest) => void;
  onClose: () => void;
  /** Pin/unpin a worktree database; main pushes a fresh topology afterwards. */
  onSetProtected: (dbName: string, value: boolean) => void;
  /** For on-demand lookups scoped to the project (e.g. a backup's behind-main hint). */
  projectId: string;
  /** False when the last topology poll could not reach Postgres — DB state is then unknown, not absent. */
  reachable: boolean;
  selectedId: SelectionId;
}

/**
 * The right-hand detail panel: a thin dispatcher that maps the selected node to the
 * matching detail component in `./detail/`. Each node type owns its own file.
 */
export const DetailPanel = memo(function DetailPanel({
  busy,
  events,
  graph,
  naming,
  onAction,
  onClose,
  onSetProtected,
  projectId,
  reachable,
  selectedId,
}: DetailPanelProps) {
  const snapshotRebuilding = graph.snapshotState?.status === "rebuilding";
  let body: ReactNode = null;
  if (selectedId === "base" && graph.base) {
    body = (
      <BaseLikeDetail
        backups={graph.backups}
        busy={busy}
        naming={naming}
        node={graph.base}
        onAction={onAction}
        projectId={projectId}
        variant="base"
      />
    );
  } else if (selectedId === "snapshot" && graph.snapshotState) {
    body = (
      <SnapshotRunDetail
        busy={busy}
        events={events}
        name={graph.snapshot?.name ?? naming.snapshotDbName}
        onAction={onAction}
        state={graph.snapshotState}
      />
    );
  } else if (selectedId === "snapshot" && graph.snapshot) {
    body = (
      <BaseLikeDetail
        busy={busy}
        naming={naming}
        node={graph.snapshot}
        onAction={onAction}
        projectId={projectId}
        rebuilding={snapshotRebuilding}
        variant="snapshot"
      />
    );
  } else if (selectedId === "orphans") {
    body = <OrphansDetail busy={busy} onAction={onAction} onSetProtected={onSetProtected} orphans={graph.orphans} reachable={reachable} />;
  } else if (selectedId?.startsWith("wt:")) {
    const wt = graph.worktrees.find((w) => `wt:${w.path}` === selectedId);
    if (wt) {
      body = (
        <WorktreeDetail
          baseCollationMismatch={graph.base?.collationMismatch ?? null}
          busy={busy}
          key={wt.path}
          onAction={onAction}
          onSetProtected={onSetProtected}
          reachable={reachable}
          snapshotReady={!snapshotRebuilding}
          worktree={wt}
        />
      );
    }
  }

  return (
    <aside className="flex h-full w-[380px] shrink-0 flex-col border-line border-l bg-panel">
      <div className="flex h-[52px] shrink-0 items-center justify-between border-line border-b px-4">
        <span className="font-medium text-sm text-text">Details</span>
        {selectedId ? (
          <Button onClick={onClose} size="sm" variant="ghost">
            ✕
          </Button>
        ) : null}
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        {body ?? <p className="pt-8 text-center text-muted text-sm">Select a node in the topology or table to see details.</p>}
      </div>
    </aside>
  );
});
