import { cn } from "@branchkit/ui/lib/utils";
import { createFileRoute, Outlet, useLocation, useMatch, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ProjectSidebar } from "../components/project-sidebar";
import { SidebarWorktreeList } from "../components/sidebar-worktrees";
import { useProjectsContext } from "../hooks/projects-context";
import { TopologyDataProvider, useTopologyData } from "../hooks/topology-data-context";
import { usePersistedNumber } from "../hooks/use-persisted-number";
import { useWorktreeHotkeys } from "../hooks/use-worktree-hotkeys";
import { isMac } from "../lib/platform";
import { parseSelectionParam, searchForSelection, selectionWorktreePath, worktreeSelectionId } from "../lib/selection";
import { type SidebarWorktreeItem, sidebarWorktreeItems } from "../lib/sidebar-worktrees";

const SIDEBAR_MIN = 180;
const SIDEBAR_MAX = 420;
const SIDEBAR_DEFAULT = 240;

export const Route = createFileRoute("/_shell")({
  component: Shell,
});

/** The sidebar shell: project switcher + resizable divider, with the active screen in the main pane. */
function Shell() {
  const { projects } = useProjectsContext();

  // INVARIANT (poll repoint): the provider's projectId comes from the topology layout
  // MATCH, not the raw `$projectId` param — the edit route also carries the param, and
  // feeding it here would repoint main's single poll + tray to a non-active project
  // the moment its settings screen opens. Resolving against the project list also
  // keeps a stale deep-link id from reaching `topology.get`.
  const topologyMatch = useMatch({ from: "/_shell/projects/$projectId/", shouldThrow: false });
  const topologyProjectId = (topologyMatch && projects.find((p) => p.id === topologyMatch.params.projectId)?.id) ?? null;

  // The provider renders no DOM, and ShellBody (not Shell) reads it — the split exists
  // so the sidebar's worktree rows can consume the hoisted graph.
  return (
    <TopologyDataProvider projectId={topologyProjectId}>
      <ShellBody topologyProjectId={topologyProjectId} />
    </TopologyDataProvider>
  );
}

const NO_HOTKEY_ROWS: SidebarWorktreeItem[] = [];

function ShellBody({ topologyProjectId }: { topologyProjectId: string | null }) {
  const navigate = useNavigate();
  const { projects } = useProjectsContext();
  // The highlighted project follows the URL; on non-project screens (settings/gallery) nothing is active.
  const activeId = useParams({ strict: false }).projectId ?? null;
  // Footer buttons mirror the same current-location treatment as project rows.
  const pathname = useLocation({ select: (location) => location.pathname });
  const activeScreen = pathname === "/settings" ? ("settings" as const) : pathname === "/gallery" ? ("gallery" as const) : null;

  // The active project's worktree rows: one computed, ordered array feeding BOTH the
  // sidebar list and the ⌘1–9 hotkeys, so the shortcut numbers can't diverge from the
  // rendered rows. `sel` arrives loose (strict:false) — always funnel it through the validator.
  const { graph } = useTopologyData();
  const rawSel = useSearch({ strict: false, select: (search) => (search as { sel?: unknown }).sel });
  const selectedPath = selectionWorktreePath(parseSelectionParam(rawSel) ?? null);
  const worktreeItems = useMemo(() => (graph ? sidebarWorktreeItems(graph, { isMac }) : null), [graph]);

  const onSelectWorktree = useCallback(
    (path: string) => {
      if (!topologyProjectId) {
        return;
      }

      void navigate({
        to: "/projects/$projectId",
        params: { projectId: topologyProjectId },
        replace: true,
        search: (prev) => searchForSelection(prev, worktreeSelectionId(path)),
      });
    },
    [navigate, topologyProjectId]
  );

  useWorktreeHotkeys(worktreeItems ?? NO_HOTKEY_ROWS, onSelectWorktree);

  const [sidebarWidth, setSidebarWidth] = usePersistedNumber("branchkit:sidebarWidth", SIDEBAR_DEFAULT, {
    min: SIDEBAR_MIN,
    max: SIDEBAR_MAX,
  });

  const [dragging, setDragging] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);
  // The seam sits on the sidebar's border with a few px of grab area either side, so the
  // drag maps the sidebar edge to the cursor minus where within that band the grab landed.
  const grabOffsetRef = useRef(0);
  // Live value during a drag; committed to state ONCE on pointerup.
  const liveSidebarWidthRef = useRef(sidebarWidth);

  // Publish the sidebar width to :root so the body-level Sonner <Toaster> can center
  // toasts within the content area (right of the sidebar) instead of the whole window.
  useEffect(() => {
    const root = document.documentElement;

    root.style.setProperty("--branchkit-sidebar-width", `${sidebarWidth}px`);

    return () => {
      root.style.removeProperty("--branchkit-sidebar-width");
    };
  }, [sidebarWidth]);

  // During the drag the DOM is mutated directly (sidebar width, handle position,
  // aria-valuenow) — one setState + one localStorage write per drag instead of per
  // move. Safe against concurrent re-renders (e.g. a topology push): React only
  // writes style/aria when the rendered value changes, and the committed state
  // doesn't change mid-drag.
  const handleDividerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) {
      return;
    }

    const rect = shellRef.current?.getBoundingClientRect();

    if (!rect) {
      return;
    }

    const width = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, event.clientX - grabOffsetRef.current - rect.left));

    liveSidebarWidthRef.current = width;
    const sidebar = shellRef.current?.firstElementChild as HTMLElement | null;

    if (sidebar) {
      sidebar.style.width = `${width}px`;
    }

    event.currentTarget.style.left = `${width}px`;
    document.documentElement.style.setProperty("--branchkit-sidebar-width", `${width}px`);
    event.currentTarget.setAttribute("aria-valuenow", String(Math.round(width)));
  };

  return (
    // The sidebar resize seam manipulates `shellRef.firstElementChild`, which must
    // stay the <ProjectSidebar> aside.
    <div className={cn("relative flex h-full bg-background text-foreground", dragging && "select-none")} ref={shellRef}>
      <ProjectSidebar
        activeId={activeId}
        activeProjectChildren={
          topologyProjectId ? (
            <SidebarWorktreeList items={worktreeItems} onSelect={onSelectWorktree} selectedPath={selectedPath} />
          ) : undefined
        }
        activeScreen={activeScreen}
        onAdd={() => navigate({ to: "/add" })}
        onEdit={(project) =>
          navigate({ to: "/projects/$projectId/edit", params: { projectId: project.id }, search: { section: "project" } })
        }
        onOpenGallery={import.meta.env.DEV ? () => navigate({ to: "/gallery" }) : undefined}
        onOpenSettings={() => navigate({ to: "/settings", search: { section: "general" } })}
        onSelect={(id) => navigate({ to: "/projects/$projectId", params: { projectId: id } })}
        projects={projects}
        width={sidebarWidth}
      />

      <div
        aria-label="Resize sidebar"
        aria-orientation="vertical"
        aria-valuemax={SIDEBAR_MAX}
        aria-valuemin={SIDEBAR_MIN}
        aria-valuenow={Math.round(sidebarWidth)}
        aria-valuetext={`${Math.round(sidebarWidth)} pixels`}
        className="group absolute inset-y-0 z-10 flex w-2 -translate-x-1/2 cursor-col-resize items-stretch justify-center outline-none"
        onDoubleClick={() => setSidebarWidth(SIDEBAR_DEFAULT)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
            return;
          }

          event.preventDefault();
          setSidebarWidth(sidebarWidth + (event.key === "ArrowLeft" ? -10 : 10));
        }}
        onPointerDown={(event) => {
          const sidebar = shellRef.current?.firstElementChild;

          grabOffsetRef.current = sidebar ? event.clientX - sidebar.getBoundingClientRect().right : 0;
          liveSidebarWidthRef.current = sidebarWidth; // seed so a zero-move drag commits the current value
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragging(true);
        }}
        onPointerMove={handleDividerMove}
        onPointerUp={(event) => {
          event.currentTarget.releasePointerCapture(event.pointerId);
          setDragging(false);
          setSidebarWidth(liveSidebarWidthRef.current);
        }}
        role="separator"
        style={{ left: sidebarWidth }}
        tabIndex={0}
      >
        <div
          className={cn(
            "w-px transition-colors",
            dragging ? "bg-ring" : "bg-transparent group-focus-visible:bg-ring group-hover:bg-border-strong"
          )}
        />
      </div>

      <main className="min-w-0 flex-1">
        <Outlet />
      </main>
    </div>
  );
}
