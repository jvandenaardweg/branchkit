import type { ProjectInput, ProjectSummary } from "@shared/domain";
import { useCallback, useEffect, useState } from "react";

interface ProjectsState {
  add: (input: ProjectInput) => Promise<ProjectSummary>;
  /** Why the last reload failed (null when it succeeded) — the provider renders a retry card off this. */
  error: string | null;
  loading: boolean;
  projects: ProjectSummary[];
  reload: () => Promise<void>;
  remove: (id: string) => Promise<void>;
  update: (id: string, input: ProjectInput) => Promise<ProjectSummary>;
}

export function useProjects(): ProjectsState {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    // A rejected list() must not strand the app on the loading screen: record the
    // error (the provider offers a retry) and keep whatever list we already have.
    try {
      const list = await window.api.projects.list();

      setProjects(list);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "could not load projects");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const add = useCallback(
    async (input: ProjectInput) => {
      const project = await window.api.projects.add(input);

      await reload();

      return project;
    },
    [reload]
  );

  const update = useCallback(
    async (id: string, input: ProjectInput) => {
      const project = await window.api.projects.update(id, input);

      await reload();

      return project;
    },
    [reload]
  );

  const remove = useCallback(
    async (id: string) => {
      await window.api.projects.remove(id);
      await reload();
    },
    [reload]
  );

  return { projects, error, loading, reload, add, update, remove };
}
