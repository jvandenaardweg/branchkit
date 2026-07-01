import type { ProjectInput, ProjectSummary } from "@shared/domain";
import { useEffect, useState } from "react";
import { EmptyState } from "./components/empty-state";
import { ProjectForm } from "./components/project-form";
import { ProjectSidebar } from "./components/project-sidebar";
import { TopologyView } from "./components/topology-view";
import { useProjects } from "./hooks/use-projects";

type Mode = { kind: "view" } | { kind: "add" } | { kind: "edit"; project: ProjectSummary };

export function App() {
  const { projects, loading, add, update, remove } = useProjects();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: "view" });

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

  if (loading) {
    return <div className="flex h-screen items-center justify-center bg-bg text-muted text-sm">Loading…</div>;
  }

  return (
    <div className="flex h-screen bg-bg text-text">
      <ProjectSidebar
        activeId={activeId}
        onAdd={() => setMode({ kind: "add" })}
        onEdit={(project) => setMode({ kind: "edit", project })}
        onSelect={(id) => {
          setActiveId(id);
          setMode({ kind: "view" });
        }}
        projects={projects}
      />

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
        ) : activeProject ? (
          <TopologyView key={activeProject.id} project={activeProject} />
        ) : (
          <EmptyState onAdd={() => setMode({ kind: "add" })} />
        )}
      </main>
    </div>
  );
}
