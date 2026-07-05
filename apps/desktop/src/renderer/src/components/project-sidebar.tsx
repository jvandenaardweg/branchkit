import type { ProjectSummary } from "@shared/domain";
import { useProjectAvatar } from "../hooks/use-project-avatar";
import { cn } from "../lib/cn";
import { LayersIcon, PlusIcon, SettingsIcon } from "./icons";
import { Button } from "./ui/button";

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
        <h2 className="px-2 pt-2 pb-2.5 text-faint text-xs">Projects</h2>
        <div className="flex flex-col gap-1">
          {projects.map((project) => (
            <div
              className={cn(
                "group flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-sm",
                project.id === activeId ? "bg-panel-2 text-text" : "text-muted hover:bg-panel-2 hover:text-text"
              )}
              key={project.id}
              onClick={() => onSelect(project.id)}
            >
              <ProjectAvatar project={project} />
              <div className="min-w-0 flex-1 truncate font-medium" title={project.repoDir}>
                {project.name}
              </div>
              <Button
                aria-label="Edit project"
                className="app-no-drag shrink-0 opacity-0 group-hover:opacity-100"
                onClick={(event) => {
                  event.stopPropagation();
                  onEdit(project);
                }}
                size="sm"
                square
                variant="ghost"
              >
                <SettingsIcon />
              </Button>
            </div>
          ))}
        </div>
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

/**
 * The GitHub org/user avatar for a project (a `data:` URI fetched + cached in main),
 * falling back to a monogram tile — same shape/size — when the repo has no GitHub
 * remote or the avatar hasn't loaded yet, so rows stay aligned.
 */
function ProjectAvatar({ project }: { project: ProjectSummary }) {
  const avatar = useProjectAvatar(project.id);
  const monogram = project.name.trim().charAt(0).toUpperCase() || "?";
  return (
    <div className="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-md border border-line bg-panel-3 font-medium text-muted text-xs">
      {avatar ? <img alt="" className="size-full object-cover" src={avatar} /> : <span>{monogram}</span>}
    </div>
  );
}
