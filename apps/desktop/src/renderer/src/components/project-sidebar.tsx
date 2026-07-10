import { Button } from "@pg-worktrees/ui/components/button";
import { cn } from "@pg-worktrees/ui/lib/utils";
import type { ProjectSummary } from "@shared/domain";

import { useProjectAvatar } from "../hooks/use-project-avatar";
import { isMac } from "../lib/platform";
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
    <aside className="flex shrink-0 flex-col border-border border-r bg-sidebar" style={{ width }}>
      {/* Traffic-light clearance + drag strip for the frameless mac window; a framed
          (Linux) window has real chrome above, so restore the normal top padding. */}
      {isMac ? <div className="app-drag h-10 shrink-0" /> : null}

      <div className={cn("flex-1 overflow-y-auto p-2", isMac && "pt-0")}>
        <h2 className="px-2 pt-0 pb-2.5 text-faint text-xs">Projects</h2>
        <div className="flex flex-col gap-1">
          {projects.map((project) => (
            <div className="group relative flex items-center" key={project.id}>
              <button
                aria-current={project.id === activeId ? "page" : undefined}
                className={cn(
                  "relative flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  // Selected reads brighter than the hover fill (surface-3 vs surface-2), so the
                  // active project never looks merely hovered.
                  project.id === activeId
                    ? "bg-surface-3 text-foreground"
                    : "text-muted-foreground hover:bg-surface-2 hover:text-foreground"
                )}
                onClick={() => onSelect(project.id)}
                title={project.name}
                type="button"
              >
                <ProjectAvatar project={project} />
                <div className="min-w-0 flex-1 truncate font-medium">{project.name}</div>
              </button>
              <Button
                aria-label="Edit project"
                // Centered via auto-margins (inset-y-0 + my-auto), NOT a transform: the Button's
                // own `active:translate-y-px` press nudge would otherwise replace a centering
                // transform and drop the button ~14px out from under the cursor, eating the click.
                className="app-no-drag absolute inset-y-0 right-1 my-auto opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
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

      <div className="border-border border-t p-2">
        <Button className="w-full justify-start" onClick={onAdd} variant="ghost">
          <PlusIcon className="size-4" data-icon="inline-start" />
          Add project
        </Button>
        <Button className="w-full justify-start" onClick={onOpenSettings} variant="ghost">
          <SettingsIcon className="size-4" data-icon="inline-start" />
          Settings
        </Button>
        {onOpenGallery ? (
          <Button className="w-full justify-start" onClick={onOpenGallery} variant="ghost">
            <LayersIcon className="size-4" data-icon="inline-start" />
            Components
          </Button>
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
export function ProjectAvatar({ project, className }: { project: ProjectSummary; className?: string }) {
  const avatar = useProjectAvatar(project.id);
  const monogram = project.name.trim().charAt(0).toUpperCase() || "?";
  return (
    <div
      className={cn(
        "flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-md bg-surface-3 font-medium text-muted-foreground text-xs",
        className
      )}
    >
      {avatar ? <img alt="" className="size-full object-cover" src={avatar} /> : <span>{monogram}</span>}
    </div>
  );
}
