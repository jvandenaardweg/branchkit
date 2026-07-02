import type { ProjectInput, ProjectSummary } from "@shared/domain";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { AppSettings } from "./components/app-settings";
import { ProjectForm } from "./components/project-form";
import { ProjectSidebar } from "./components/project-sidebar";
import { SetupScreen } from "./components/setup-screen";
import { TopologyView } from "./components/topology-view";
import { usePersistedNumber } from "./hooks/use-persisted-number";
import { useProjects } from "./hooks/use-projects";
import { cn } from "./lib/cn";

type Mode = { kind: "view" } | { kind: "add" } | { kind: "edit"; project: ProjectSummary } | { kind: "settings" };

export function App() {
  const { projects, loading, reload, add, update, remove } = useProjects();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: "view" });
  const [sidebarWidth, setSidebarWidth] = usePersistedNumber("pgwt:sidebarWidth", 240, { min: 180, max: 420 });
  const [dragging, setDragging] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);
  // The handle floats centered in the main pane's 24px content gutter (p-6), so the drag
  // maps the sidebar edge to the cursor minus where on/near the handle the grab landed.
  const grabOffsetRef = useRef(0);

  const handleDividerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) {
      return;
    }
    const rect = shellRef.current?.getBoundingClientRect();
    if (!rect) {
      return;
    }
    setSidebarWidth(event.clientX - grabOffsetRef.current - rect.left);
  };

  // Keep a valid active project selected as the list changes.
  useEffect(() => {
    if (projects.length === 0) {
      setActiveId(null);
      return;
    }
    setActiveId((current) => (current && projects.some((p) => p.id === current) ? current : projects[0].id));
  }, [projects]);

  // Tell the main process which project is active so the tray + single topology poll
  // mirror the window (and it's restored across launches).
  useEffect(() => {
    window.api.projects.setActive(activeId);
  }, [activeId]);

  // Follow active-project changes pushed by main (e.g. the tray's project switcher), so the
  // window and the tray never point at different projects.
  useEffect(() => {
    return window.api.projects.onActiveChanged((id) => {
      if (id) {
        setActiveId(id);
        setMode({ kind: "view" });
      }
    });
  }, []);

  const activeProject = projects.find((p) => p.id === activeId) ?? null;

  const handleAddSubmit = async (input: ProjectInput) => {
    const created = await add(input);
    setActiveId(created.id);
    setMode({ kind: "view" });
  };

  const handleEditSubmit = async (id: string, input: ProjectInput) => {
    await update(id, input);
    setMode({ kind: "view" });
  };

  const handleDelete = async (id: string) => {
    await remove(id);
    setMode({ kind: "view" });
  };

  // The setup screen creates the project + snapshot itself; App only learns about it here.
  const handleSetupComplete = async (projectId: string) => {
    await reload();
    setActiveId(projectId);
    setMode({ kind: "view" });
  };

  if (loading) {
    return <div className="flex h-screen items-center justify-center bg-bg text-muted text-sm">Loading…</div>;
  }

  if (projects.length === 0) {
    return <SetupScreen onComplete={handleSetupComplete} />;
  }

  return (
    <div className={cn("relative flex h-screen bg-bg text-text", dragging && "select-none")} ref={shellRef}>
      <ProjectSidebar
        activeId={activeId}
        onAdd={() => setMode({ kind: "add" })}
        onEdit={(project) => setMode({ kind: "edit", project })}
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
        aria-valuemax={420}
        aria-valuemin={180}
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
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragging(true);
        }}
        onPointerMove={handleDividerMove}
        onPointerUp={(event) => {
          event.currentTarget.releasePointerCapture(event.pointerId);
          setDragging(false);
        }}
        role="separator"
        style={{ left: sidebarWidth + 12 }}
        tabIndex={0}
      >
        <div
          className={cn("h-16 w-1 rounded-full bg-line transition-colors group-hover:bg-line-strong", dragging && "bg-line-selected")}
        />
      </div>

      <main className="min-w-0 flex-1">
        {mode.kind === "add" ? (
          <ProjectForm initial={null} onCancel={() => setMode({ kind: "view" })} onSubmit={handleAddSubmit} />
        ) : mode.kind === "edit" ? (
          <ProjectForm
            initial={mode.project}
            onCancel={() => setMode({ kind: "view" })}
            onDelete={handleDelete}
            onSubmit={(input) => handleEditSubmit(mode.project.id, input)}
          />
        ) : mode.kind === "settings" ? (
          <AppSettings onClose={() => setMode({ kind: "view" })} />
        ) : activeProject ? (
          <TopologyView key={activeProject.id} project={activeProject} />
        ) : null}
      </main>
    </div>
  );
}
