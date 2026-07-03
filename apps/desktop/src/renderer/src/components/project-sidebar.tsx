import type { ProjectSummary } from "@shared/domain";
import { cn } from "../lib/cn";
import { LayersIcon, PlusIcon, SettingsIcon } from "./icons";

interface ProjectSidebarProps {
  activeId: string | null;
  onAdd: () => void;
  onEdit: (project: ProjectSummary) => void;
  /** Dev-only: opens the component gallery. Absent in production builds. */
  onOpenGallery?: () => void;
  onOpenSettings: () => void;
  onSelect: (id: string) => void;
  projects: ProjectSummary[];
  width: number;
}

export function ProjectSidebar({ projects, activeId, width, onSelect, onAdd, onEdit, onOpenGallery, onOpenSettings }: ProjectSidebarProps) {
  return (
    <aside className="flex shrink-0 flex-col border-line border-r bg-panel" style={{ width }}>
      <div className="app-drag flex h-14 shrink-0 items-center gap-2 border-line border-b pr-3 pl-20">
        <div className="flex size-6 items-center justify-center rounded bg-panel-2 text-green">
          <LayersIcon className="size-4" />
        </div>
        <span className="font-semibold text-sm text-text">pg-worktrees</span>
      </div>

      <div className="flex-1 overflow-y-auto p-2">
        <div className="px-2 pt-2 pb-1 text-faint text-xs uppercase tracking-wide">Projects</div>
        {projects.map((project) => (
          <div
            className={cn(
              "group flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm",
              project.id === activeId ? "bg-panel-2 text-text" : "text-muted hover:bg-panel-2 hover:text-text"
            )}
            key={project.id}
            onClick={() => onSelect(project.id)}
          >
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{project.name}</div>
              <div className="truncate text-faint text-xs" title={project.repoDir}>
                {project.repoDir}
              </div>
            </div>
            <button
              aria-label="Edit project"
              className="app-no-drag shrink-0 rounded p-1 text-faint opacity-0 hover:bg-panel-3 hover:text-text group-hover:opacity-100"
              onClick={(event) => {
                event.stopPropagation();
                onEdit(project);
              }}
              type="button"
            >
              <SettingsIcon className="size-4" />
            </button>
          </div>
        ))}
      </div>

      <div className="border-line border-t p-2">
        <button
          className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-muted text-sm hover:bg-panel-2 hover:text-text"
          onClick={onAdd}
          type="button"
        >
          <PlusIcon className="size-4" />
          Add project
        </button>
        <button
          className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-muted text-sm hover:bg-panel-2 hover:text-text"
          onClick={onOpenSettings}
          type="button"
        >
          <SettingsIcon className="size-4" />
          Settings
        </button>
        {onOpenGallery ? (
          <button
            className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-muted text-sm hover:bg-panel-2 hover:text-text"
            onClick={onOpenGallery}
            type="button"
          >
            <LayersIcon className="size-4" />
            Components
          </button>
        ) : null}
      </div>
    </aside>
  );
}
