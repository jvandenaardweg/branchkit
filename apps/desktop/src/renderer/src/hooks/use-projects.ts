import type { ProjectInput, ProjectSummary } from "@shared/domain";
import { useCallback, useEffect, useState } from "react";

interface ProjectsState {
  add: (input: ProjectInput) => Promise<ProjectSummary>;
  loading: boolean;
  projects: ProjectSummary[];
  reload: () => Promise<void>;
  remove: (id: string) => Promise<void>;
  update: (id: string, input: ProjectInput) => Promise<ProjectSummary>;
}

export function useProjects(): ProjectsState {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    const list = await window.api.projects.list();
    setProjects(list);
    setLoading(false);
  }, []);

  useEffect(() => {
    reload();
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

  return { projects, loading, reload, add, update, remove };
}
