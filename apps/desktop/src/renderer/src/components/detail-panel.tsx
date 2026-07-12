import { Button } from "@branchkit/ui/components/button";
import type { ActionKind, ActionRequest, NamingSettings, TopologyGraph } from "@shared/domain";
import type { ReactNode, Ref } from "react";
import { memo } from "react";

import type { ActivityEntry } from "../hooks/use-action-runner";
import { BaseLikeDetail, BaseLikeHeaderActions } from "./detail/base-detail";
import { OrphansDetail } from "./detail/orphans-detail";
import { SnapshotRunDetail } from "./detail/snapshot-run-detail";
import { WorktreeDetail, WorktreeHeaderActions, WorktreeHeaderTitle } from "./detail/worktree-detail";
import { XIcon } from "./icons";
import type { SelectionId } from "./topology-canvas";

interface DetailPanelProps {
  busy: ActionKind | null;
  /** The in-flight action's target worktree (if any), so busy labels only show on the acted-on worktree. */
  busyWorktreePath: string | null;
  /** This window's streamed action log — the snapshot detail tails it while it owns the rebuild. */
  events: ActivityEntry[];
  graph: TopologyGraph;
  naming: NamingSettings;
  onAction: (request: ActionRequest) => void;
  onClose: () => void;
  /** Pin/unpin a worktree database; main pushes a fresh topology afterwards. */
  onSetProtected: (dbName: string, value: boolean) => void;
  /** Open the review-changes screen for a worktree (schema by default, or the data view). */
  onViewChanges: (worktreePath: string, view?: "schema" | "data") => void;
  /** For on-demand lookups scoped to the project (e.g. a backup's behind-main hint). */
  projectId: string;
  /** False when the last topology poll could not reach Postgres — DB state is then unknown, not absent. */
  reachable: boolean;
  ref?: Ref<HTMLElement>;
  selectedId: SelectionId;
  /** Resizable pane width, driven by the canvas↔detail seam. */
  width: number;
}

/** The pane header's title for a base/snapshot node: just the database name (truncated). */
function HeaderName({ name }: { name: string }) {
  return (
    <span className="min-w-0 truncate text-foreground text-sm" title={name}>
      {name}
    </span>
  );
}

/**
 * The right-hand detail panel: a thin dispatcher that maps the selected node to the
 * matching detail component in `./detail/`. Each node type owns its own file.
 */
export const DetailPanel = memo(function DetailPanel({
  busy,
  busyWorktreePath,
  events,
  graph,
  naming,
  onAction,
  onClose,
  onSetProtected,
  onViewChanges,
  projectId,
  reachable,
  ref,
  selectedId,
  width,
}: DetailPanelProps) {
  const snapshotRebuilding = graph.snapshotState?.status === "rebuilding";
  let body: ReactNode = null;
  // The pane header carries the selected entity's identity + actions; non-worktree
  // panes keep the generic "Details" title (they render their own name in the body).
  let title: ReactNode = <span className="font-medium text-foreground text-sm">Details</span>;
  let actions: ReactNode = null;
  if (selectedId === "base" && graph.base) {
    title = <HeaderName name={graph.base.name} />;
    actions = <BaseLikeHeaderActions node={graph.base} />;
    body = (
      <BaseLikeDetail
        backups={graph.backups}
        baseMigrationStatus={graph.baseMigrationStatus}
        busy={busy}
        node={graph.base}
        onAction={onAction}
        projectId={projectId}
        variant="base"
      />
    );
  } else if (selectedId === "snapshot" && graph.snapshotState) {
    title = <HeaderName name={graph.snapshot?.name ?? naming.snapshotDbName} />;
    body = <SnapshotRunDetail busy={busy} events={events} onAction={onAction} state={graph.snapshotState} />;
  } else if (selectedId === "snapshot" && graph.snapshot) {
    title = <HeaderName name={graph.snapshot.name} />;
    actions = <BaseLikeHeaderActions node={graph.snapshot} />;
    body = (
      <BaseLikeDetail
        busy={busy}
        node={graph.snapshot}
        onAction={onAction}
        projectId={projectId}
        rebuilding={snapshotRebuilding}
        variant="snapshot"
      />
    );
  } else if (selectedId === "orphans" || selectedId?.startsWith("orphan:")) {
    body = (
      <OrphansDetail
        busy={busy}
        highlightedName={selectedId.startsWith("orphan:") ? selectedId.slice("orphan:".length) : null}
        onAction={onAction}
        onSetProtected={onSetProtected}
        orphans={graph.orphans}
        reachable={reachable}
      />
    );
  } else if (selectedId?.startsWith("wt:")) {
    const wt = graph.worktrees.find((w) => `wt:${w.path}` === selectedId);
    if (wt) {
      title = <WorktreeHeaderTitle worktree={wt} />;
      actions = (
        <WorktreeHeaderActions
          busy={busy}
          key={wt.path}
          onAction={onAction}
          onSetProtected={onSetProtected}
          reachable={reachable}
          worktree={wt}
        />
      );
      body = (
        <WorktreeDetail
          baseCollationMismatch={graph.base?.collationMismatch ?? null}
          baseDbName={naming.baseDbName}
          busy={busy}
          busyWorktreePath={busyWorktreePath}
          key={wt.path}
          onAction={onAction}
          onViewChanges={onViewChanges}
          projectId={projectId}
          reachable={reachable}
          snapshotReady={!snapshotRebuilding}
          worktree={wt}
        />
      );
    }
  }

  return (
    <aside className="flex h-full shrink-0 flex-col bg-card" ref={ref} style={{ width }}>
      <div className="flex h-[52px] shrink-0 items-center gap-2 border-border border-b px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2">{title}</div>
        <div className="flex shrink-0 items-center gap-1">
          {actions}
          {selectedId ? (
            <Button aria-label="Close details" onClick={onClose} size="sm" square variant="ghost">
              <XIcon />
            </Button>
          ) : null}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        {body ?? <p className="pt-8 text-center text-muted-foreground text-sm">Select a node in the topology or table to see details.</p>}
      </div>
    </aside>
  );
});
