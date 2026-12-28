import { Button } from "@branchkit/ui/components/button";
import { EmptyState } from "@branchkit/ui/components/empty-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@branchkit/ui/components/tabs";
import type { ActionKind, ActionRequest, NamingSettings, TopologyGraph } from "@shared/domain";
import type { ReactNode } from "react";
import { memo } from "react";

import type { DetailTab, SelectionId } from "../lib/selection";
import { DataDiffView } from "./data-diff-view";
import { BaseLikeDetail, BaseLikeHeaderActions } from "./detail/base-detail";
import { OrphansDetail } from "./detail/orphans-detail";
import { SnapshotRunDetail } from "./detail/snapshot-run-detail";
import { PromoteControl, WorktreeDetail, WorktreeHeaderActions, WorktreeHeaderTitle } from "./detail/worktree-detail";
import { XIcon } from "./icons";
import { ProjectOverview } from "./project-overview";
import { SchemaDiffView } from "./schema-diff-view";
import { worktreeVerdict } from "./status-pill";

interface DetailPanelProps {
  busy: ActionKind | null;
  /** The in-flight action's target worktree (if any), so busy labels only show on the acted-on worktree. */
  busyWorktreePath: string | null;
  /** Why the topology failed to load (with `graph` null); rendered in the placeholder body. */
  error: string | null;
  graph: TopologyGraph | null;
  loading: boolean;
  naming: NamingSettings;
  onAction: (request: ActionRequest) => void;
  onClose: () => void;
  /** Opens the project's Integrations settings (the overview's provisioning teaser). */
  onOpenIntegrations: () => void;
  /** Selects a node (the overview's base/snapshot headers navigate the same way the canvas does). */
  onSelect: (id: SelectionId) => void;
  /** Pin/unpin a worktree database; main pushes a fresh topology afterwards. */
  onSetProtected: (dbName: string, value: boolean) => void;
  /** Switch the worktree pane's tab (writes the routed `?tab` param). */
  onTabChange: (tab: DetailTab) => void;
  /** For on-demand lookups scoped to the project (e.g. a backup's behind-main hint). */
  projectId: string;
  /** False when the last topology poll could not reach Postgres — DB state is then unknown, not absent. */
  reachable: boolean;
  selectedId: SelectionId;
  /** The worktree pane's active tab; "overview" for every non-worktree selection. */
  tab: DetailTab;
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
 * The full-width detail pane below the canvas: a thin dispatcher that maps the selected
 * node to the matching detail component in `./detail/`, and to the {@link ProjectOverview}
 * when nothing (or a vanished worktree) is selected. Each node type owns its own file.
 */
export const DetailPanel = memo(function DetailPanel({
  busy,
  busyWorktreePath,
  error,
  graph,
  loading,
  naming,
  onAction,
  onClose,
  onOpenIntegrations,
  onSelect,
  onSetProtected,
  onTabChange,
  projectId,
  reachable,
  selectedId,
  tab,
}: DetailPanelProps) {
  if (!graph) {
    return (
      <section className="flex min-h-0 flex-1 flex-col bg-card">
        <PaneHeader title={<span className="font-medium text-foreground text-sm">Details</span>} />
        <EmptyState className="flex-1 p-6" title={loading ? "Loading topology…" : (error ?? "No data")} tone={loading ? "muted" : "red"} />
      </section>
    );
  }

  const snapshotRebuilding = graph.snapshotState?.status === "rebuilding";
  const wt = selectedId?.startsWith("wt:") ? graph.worktrees.find((w) => `wt:${w.path}` === selectedId) : undefined;

  if (wt) {
    // The one verdict computation for this selection — header dot, Promote gate, and
    // the Overview body all read the same object (never re-derived downstream).
    const verdict = worktreeVerdict({
      baseCollationMismatch: graph.base?.collationMismatch ?? null,
      dbExists: wt.dbExists,
      migrations: wt.migrations,
      reachable,
      slugCollisionBranches: wt.slugCollisionBranches,
    });

    // A deep link can name the data tab for a worktree whose trigger is disabled
    // (no DB / unreachable) — coerce to Overview instead of rendering a dead diff.
    const dataTabEnabled = wt.dbExists && reachable;
    // Another database closes an open question: what was asked was about the one before.
    const dialogKey = `${wt.path}:${wt.dbName}`;
    const activeTab = tab === "data" && !dataTabEnabled ? "overview" : tab;

    return (
      <section className="flex min-h-0 flex-1 flex-col bg-card">
        <PaneHeader
          actions={
            <>
              {reachable && wt.dbExists ? (
                <PromoteControl
                  baseDbName={naming.baseDbName}
                  branch={wt.branch ?? ""}
                  busy={busy}
                  busyHere={busyWorktreePath === wt.path}
                  key={dialogKey}
                  onConfirm={() => onAction({ kind: "promote", dbName: wt.dbName, worktreePath: wt.path })}
                  onReviewDiff={() => onTabChange("data")}
                  projectId={projectId}
                  promoteAllowed={verdict.promoteAllowed}
                  snapshotReady={!snapshotRebuilding}
                  unverified={!wt.migrations.guarded}
                  worktreePath={wt.path}
                />
              ) : null}
              <WorktreeHeaderActions
                busy={busy}
                key={`menu:${dialogKey}`}
                onAction={onAction}
                onSetProtected={onSetProtected}
                reachable={reachable}
                worktree={wt}
              />
            </>
          }
          onClose={onClose}
          title={<WorktreeHeaderTitle verdict={verdict} worktree={wt} />}
        />
        <Tabs className="flex min-h-0 flex-1 flex-col gap-0" onValueChange={(value) => onTabChange(value as DetailTab)} value={activeTab}>
          <div className="flex h-10 shrink-0 items-center border-border border-b px-4">
            <TabsList variant="line">
              <TabsTrigger value="overview">Overview</TabsTrigger>
              <TabsTrigger value="schema">Schema changes</TabsTrigger>
              <TabsTrigger disabled={!dataTabEnabled} value="data">
                Data changes
              </TabsTrigger>
            </TabsList>
          </div>
          <TabsContent className="min-h-0 flex-1 overflow-y-auto" value="overview">
            <WorktreeDetail
              busy={busy}
              busyWorktreePath={busyWorktreePath}
              key={dialogKey}
              onAction={onAction}
              onOpenTab={onTabChange}
              projectId={projectId}
              reachable={reachable}
              snapshotReady={!snapshotRebuilding}
              verdict={verdict}
              worktree={wt}
            />
          </TabsContent>
          {/* Panels stay unmounted until activated (no keepMounted), so the diff views'
              self-fetches remain activation-lazy — same behavior as the old /diff route. */}
          <TabsContent className="flex min-h-0 flex-1 flex-col" value="schema">
            <SchemaDiffView projectId={projectId} worktree={wt} />
          </TabsContent>
          <TabsContent className="flex min-h-0 flex-1 flex-col" value="data">
            <DataDiffView projectId={projectId} worktree={wt} />
          </TabsContent>
        </Tabs>
      </section>
    );
  }

  let body: ReactNode = null;
  let title: ReactNode = null;
  let actions: ReactNode = null;

  if (selectedId === "base" && graph.base) {
    title = <HeaderName name={graph.base.name} />;
    actions = <BaseLikeHeaderActions node={graph.base} />;

    body = (
      <BaseLikeDetail
        backups={graph.backups}
        baseMigrationStatus={graph.baseMigrationStatus}
        busy={busy}
        mainCheckoutStatus={graph.mainCheckoutStatus}
        node={graph.base}
        onAction={onAction}
        originFetch={graph.originFetch ?? null}
        projectId={projectId}
        variant="base"
      />
    );
  } else if (selectedId === "snapshot" && graph.snapshotState) {
    title = <HeaderName name={graph.snapshot?.name ?? naming.snapshotDbName} />;
    body = <SnapshotRunDetail busy={busy} onAction={onAction} state={graph.snapshotState} />;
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
    title = <span className="font-medium text-foreground text-sm">Orphaned databases</span>;

    body = (
      <OrphansDetail
        busy={busy}
        highlightedName={selectedId.startsWith("orphan:") ? selectedId.slice("orphan:".length) : null}
        onAction={onAction}
        onSetProtected={onSetProtected}
        orphans={graph.orphans}
        reachable={reachable}
        unclaimed={graph.unclaimed}
      />
    );
  }

  if (body) {
    return (
      <section className="flex min-h-0 flex-1 flex-col bg-card">
        <PaneHeader actions={actions} onClose={onClose} title={title} />
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {/* Readability cap for the single-column node details; their -mx-4 full-bleed
              dividers still span edge-to-edge against this wrapper's padding. */}
          <div className="mx-auto w-full max-w-3xl">{body}</div>
        </div>
      </section>
    );
  }

  // No selection — or a selected worktree that vanished mid-session (fall back instead
  // of a dead message; NO URL mutation from render, so it self-heals if it reappears).
  return (
    <section className="flex min-h-0 flex-1 flex-col bg-card">
      <PaneHeader
        onClose={selectedId ? onClose : undefined}
        title={<span className="font-medium text-foreground text-sm">Overview</span>}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ProjectOverview
          busy={busy}
          graph={graph}
          naming={naming}
          onAction={onAction}
          onOpenIntegrations={onOpenIntegrations}
          onSelect={onSelect}
          onSetProtected={onSetProtected}
          reachable={reachable}
        />
      </div>
    </section>
  );
});

/** The pane's 52px header bar: identity cluster + actions + the close (deselect) button. */
function PaneHeader({ actions, onClose, title }: { actions?: ReactNode; onClose?: () => void; title: ReactNode }) {
  return (
    <div className="flex h-[52px] shrink-0 items-center gap-2 border-border border-b px-4">
      <div className="flex min-w-0 flex-1 items-center gap-2">{title}</div>
      <div className="flex shrink-0 items-center gap-1">
        {actions}
        {onClose ? (
          <Button aria-label="Close details" onClick={onClose} size="sm" square variant="ghost">
            <XIcon />
          </Button>
        ) : null}
      </div>
    </div>
  );
}
