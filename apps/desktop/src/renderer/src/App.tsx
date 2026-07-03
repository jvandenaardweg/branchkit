import type { ProjectInput, ProjectSummary } from "@shared/domain";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { AppSettings } from "./components/app-settings";
import { GalleryScreen } from "./components/gallery-screen";
import { ProjectForm } from "./components/project-form";
import { ProjectIntegrations } from "./components/project-integrations";
import { ProjectSidebar } from "./components/project-sidebar";
import { SetupScreen } from "./components/setup-screen";
import { TopologyView } from "./components/topology-view";
import { EmptyState } from "./components/ui/empty-state";
import { usePersistedNumber } from "./hooks/use-persisted-number";
import { useProjects } from "./hooks/use-projects";
import { cn } from "./lib/cn";

type Mode =
  | { kind: "view" }
  | { kind: "add" }
  | { kind: "edit"; project: ProjectSummary; tab: "general" | "integrations" }
  | { kind: "settings" }
  | { kind: "gallery" };

const SIDEBAR_MIN = 180;
const SIDEBAR_MAX = 420;

export function App() {
  const { projects, loading, reload, update, remove } = useProjects();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: "view" });
  const [sidebarWidth, setSidebarWidth] = usePersistedNumber("pgwt:sidebarWidth", 240, { min: SIDEBAR_MIN, max: SIDEBAR_MAX });
  const [dragging, setDragging] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);
  // The handle floats centered in the main pane's 24px content gutter (p-6), so the drag
  // maps the sidebar edge to the cursor minus where on/near the handle the grab landed.
  const grabOffsetRef = useRef(0);
  // Live value during a drag; committed to state ONCE on pointerup.
  const liveSidebarWidthRef = useRef(sidebarWidth);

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
    event.currentTarget.style.left = `${width + 12}px`;
    event.currentTarget.setAttribute("aria-valuenow", String(Math.round(width)));
  };

  // Seeding gate: setActive must not fire before the persisted active project is restored,
  // or the launch echo (null, then projects[0]) would clobber the persisted id and discard
  // the startup build. `remoteActiveRef` marks an id main itself pushed (tray switch) so we
  // don't echo it straight back; main-side same-id guards make both belt-and-braces.
  const [seeded, setSeeded] = useState(false);
  const remoteActiveRef = useRef<string | null>(null);

  // Keep a valid active project selected as the list changes; on first load, restore the
  // persisted active project (falling back to the first in the list).
  useEffect(() => {
    if (loading) {
      return;
    }
    if (projects.length === 0) {
      setActiveId(null);
      setSeeded(true);
      return;
    }
    if (!seeded) {
      let cancelled = false;
      void window.api.projects.getLastActive().then((persisted) => {
        if (cancelled) {
          return;
        }
        setActiveId((current) => current ?? (persisted && projects.some((p) => p.id === persisted) ? persisted : projects[0].id));
        setSeeded(true);
      });
      return () => {
        cancelled = true;
      };
    }
    setActiveId((current) => (current && projects.some((p) => p.id === current) ? current : projects[0].id));
  }, [projects, loading, seeded]);

  // Tell the main process which project is active so the tray + single topology poll
  // mirror the window (and it's restored across launches).
  useEffect(() => {
    if (!seeded) {
      return;
    }
    if (remoteActiveRef.current !== null && remoteActiveRef.current === activeId) {
      remoteActiveRef.current = null; // consume the marker; a later local switch back must still send
      return;
    }
    window.api.projects.setActive(activeId);
  }, [activeId, seeded]);

  // Follow active-project changes pushed by main (e.g. the tray's project switcher), so the
  // window and the tray never point at different projects.
  useEffect(
    () =>
      window.api.projects.onActiveChanged((id) => {
        if (id) {
          remoteActiveRef.current = id;
          setActiveId(id);
          setMode({ kind: "view" });
        }
      }),
    []
  );

  const activeProject = projects.find((p) => p.id === activeId) ?? null;

  const handleEditSubmit = async (id: string, input: ProjectInput) => {
    await update(id, input);
    setMode({ kind: "view" });
  };

  const handleDelete = async (id: string) => {
    await remove(id);
    setMode({ kind: "view" });
  };

  // The setup screen only creates the project; the first snapshot refresh runs in the
  // topology (immediate handoff), kicked once by TopologyView via autoStartRefresh.
  const [initialRefreshId, setInitialRefreshId] = useState<string | null>(null);
  const handleSetupComplete = async (projectId: string) => {
    await reload();
    setActiveId(projectId);
    setInitialRefreshId(projectId);
    setMode({ kind: "view" });
  };

  if (loading) {
    return (
      <div className="h-screen bg-bg">
        <EmptyState className="h-full" title="Loading…" />
      </div>
    );
  }

  if (projects.length === 0) {
    return <SetupScreen onComplete={handleSetupComplete} />;
  }

  // "Add project" reuses the first-run flow, full-window — the screen talks to
  // window.api directly, so the project list (and this shell) stays stable
  // mid-create; App learns about the new project via onComplete.
  if (mode.kind === "add") {
    return <SetupScreen onCancel={() => setMode({ kind: "view" })} onComplete={handleSetupComplete} title="Create project" />;
  }

  return (
    <div className={cn("relative flex h-screen bg-bg text-text", dragging && "select-none")} ref={shellRef}>
      <ProjectSidebar
        activeId={activeId}
        onAdd={() => setMode({ kind: "add" })}
        onEdit={(project) => setMode({ kind: "edit", project, tab: "general" })}
        onOpenGallery={import.meta.env.DEV ? () => setMode({ kind: "gallery" }) : undefined}
        onOpenSettings={() => setMode({ kind: "settings" })}
        onSelect={(id) => {
          setActiveId(id);
          setMode({ kind: "view" });
        }}
        projects={projects}
        width={sidebarWidth}
      />

      <div
        aria-orientation="vertical"
        aria-valuemax={SIDEBAR_MAX}
        aria-valuemin={SIDEBAR_MIN}
        aria-valuenow={Math.round(sidebarWidth)}
        className="group absolute inset-y-0 z-10 flex w-2 -translate-x-1/2 cursor-col-resize items-center justify-center"
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            setSidebarWidth(sidebarWidth + (event.key === "ArrowLeft" ? -10 : 10));
          }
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
        style={{ left: sidebarWidth + 12 }}
        tabIndex={0}
      >
        <div className={cn("h-16 w-1 rounded-full bg-line transition-colors group-hover:bg-line-strong", dragging && "bg-line-selected")} />
      </div>

      <main className="min-w-0 flex-1">
        {mode.kind === "edit" && mode.tab === "general" ? (
          <ProjectForm
            initial={mode.project}
            onCancel={() => setMode({ kind: "view" })}
            onDelete={handleDelete}
            onOpenIntegrations={() => setMode({ kind: "edit", project: mode.project, tab: "integrations" })}
            onSubmit={(input) => handleEditSubmit(mode.project.id, input)}
          />
        ) : mode.kind === "edit" ? (
          <ProjectIntegrations
            onClose={() => setMode({ kind: "view" })}
            onOpenGeneral={() => setMode({ kind: "edit", project: mode.project, tab: "general" })}
            project={mode.project}
          />
        ) : mode.kind === "settings" ? (
          <AppSettings onClose={() => setMode({ kind: "view" })} />
        ) : mode.kind === "gallery" ? (
          <GalleryScreen onClose={() => setMode({ kind: "view" })} />
        ) : activeProject ? (
          <TopologyView
            autoStartRefresh={activeProject.id === initialRefreshId}
            key={activeProject.id}
            onAutoRefreshStarted={() => setInitialRefreshId(null)}
            onOpenIntegrations={() => setMode({ kind: "edit", project: activeProject, tab: "integrations" })}
            project={activeProject}
          />
        ) : null}
      </main>
    </div>
  );
}
