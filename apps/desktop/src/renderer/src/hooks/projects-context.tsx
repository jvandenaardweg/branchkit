import { Button } from "@branchkit/ui/components/button";
import { Card } from "@branchkit/ui/components/card";
import { EmptyState } from "@branchkit/ui/components/empty-state";
import { Notice } from "@branchkit/ui/components/notice";
import type { ProjectSummary } from "@shared/domain";
import { useNavigate } from "@tanstack/react-router";
import { createContext, type ReactNode, useCallback, useContext } from "react";

import { useProjects } from "./use-projects";

type ProjectsContextValue = ReturnType<typeof useProjects>;

const ProjectsContext = createContext<ProjectsContextValue | null>(null);

/**
 * Loads the project list once and shares it (plus the add/update/remove/reload mutators)
 * with every route. Loaders were rejected because they'd refetch on each navigation and
 * can't carry the mutators. Gates its children on the initial load so any consumer
 * (`useProjectFromParams`, the sidebar) always sees a resolved list.
 */
export function ProjectsProvider({ children }: { children: ReactNode }) {
  const value = useProjects();

  if (value.loading) {
    return (
      <div className="h-screen bg-background">
        <EmptyState className="h-full" title="Loading…" />
      </div>
    );
  }

  // A failed initial load has no list to render at all — show a retry card instead of
  // stranding the app. A failed RE-load keeps the (stale) list usable instead.
  if (value.error && value.projects.length === 0) {
    return (
      <div className="flex h-screen items-center justify-center bg-background p-6" role="alert">
        <Card className="w-full max-w-lg">
          <h1 className="font-semibold text-base text-foreground">Couldn't load projects</h1>
          <Notice tone="red">{value.error}</Notice>
          <Button className="self-start" onClick={() => void value.reload()}>
            Try again
          </Button>
        </Card>
      </div>
    );
  }

  return <ProjectsContext.Provider value={value}>{children}</ProjectsContext.Provider>;
}

export function useProjectsContext(): ProjectsContextValue {
  const ctx = useContext(ProjectsContext);

  if (!ctx) {
    throw new Error("useProjectsContext must be used within a ProjectsProvider");
  }

  return ctx;
}

/** The project addressed by the URL's `$projectId`; undefined when it no longer exists. */
export function useProjectFromParams(projectId: string): ProjectSummary | undefined {
  const { projects } = useProjectsContext();

  return projects.find((p) => p.id === projectId);
}

/**
 * The shared "open this project" handoff, fired from the wizard's Done step: reload the
 * list so the project route's lookup finds the new project, then land on its topology. The
 * wizard already started (and owns) the first snapshot build, so navigation is plain —
 * no `?fresh` handoff, and the topology no longer auto-refreshes on mount.
 */
export function useOpenProjectNavigation() {
  const navigate = useNavigate();
  const { reload } = useProjectsContext();

  return useCallback(
    async (projectId: string) => {
      await reload();
      await navigate({ to: "/projects/$projectId", params: { projectId } });
    },
    [navigate, reload]
  );
}
