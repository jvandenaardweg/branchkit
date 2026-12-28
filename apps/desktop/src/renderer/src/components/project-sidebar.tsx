import { Button } from "@branchkit/ui/components/button";
import { cn } from "@branchkit/ui/lib/utils";
import type { ProjectSummary } from "@shared/domain";
import { Fragment, type ReactNode, useMemo } from "react";

import { useProjectsContext } from "../hooks/projects-context";
import { useProjectAvatar } from "../hooks/use-project-avatar";
import { avatarTileClasses } from "../lib/avatar-colors";
import { isMac } from "../lib/platform";
import { LayersIcon, PlusIcon, SettingsIcon } from "./icons";

interface ProjectSidebarProps {
  activeId: string | null;
  /** Rendered directly under the active project's row (the worktree list); absent on non-topology screens. */
  activeProjectChildren?: ReactNode;
  /** Which non-project screen is open (settings/gallery), so its footer button shows as active. */
  activeScreen: "gallery" | "settings" | null;
  onAdd: () => void;
  onEdit: (project: ProjectSummary) => void;
  /** Dev-only: opens the component gallery. Absent in production builds. */
  onOpenGallery?: () => void;
  onOpenSettings: () => void;
  onSelect: (id: string) => void;
  projects: ProjectSummary[];
  width: number;
}

export function ProjectSidebar({
  projects,
  activeId,
  activeProjectChildren,
  activeScreen,
  width,
  onSelect,
  onAdd,
  onEdit,
  onOpenGallery,
  onOpenSettings,
}: ProjectSidebarProps) {
  return (
    <aside className="flex shrink-0 flex-col border-border border-r bg-sidebar" style={{ width }}>
      {/* Traffic-light clearance + drag strip for the frameless mac window; a framed
          (Linux) window has real chrome above, so restore the normal top padding. */}
      {isMac ? <div className="app-drag h-10 shrink-0" /> : null}

      <div className={cn("flex-1 overflow-y-auto p-2", isMac && "pt-0")}>
        <h2 className="px-2 pt-0 pb-2.5 text-faint text-xs">Projects</h2>
        <div className="flex flex-col gap-1">
          {projects.map((project) => (
            <Fragment key={project.id}>
              <div className="group relative flex items-center">
                <button
                  aria-current={project.id === activeId ? "page" : undefined}
                  className={cn(
                    // pr-9 while the gear is revealed, so long names truncate short of it instead of underneath it.
                    "relative flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring group-focus-within:pr-9 group-hover:pr-9",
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
                  aria-label={`${project.name} settings`}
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
              {project.id === activeId ? activeProjectChildren : null}
            </Fragment>
          ))}
        </div>
      </div>

      <div className="border-border border-t p-2">
        <Button className="w-full justify-start" onClick={onAdd} variant="ghost">
          <PlusIcon className="size-4" data-icon="inline-start" />
          Add project
        </Button>
        <Button
          aria-current={activeScreen === "settings" ? "page" : undefined}
          className={cn("w-full justify-start", activeScreen === "settings" && "bg-surface-3 text-foreground")}
          onClick={onOpenSettings}
          variant="ghost"
        >
          <SettingsIcon className="size-4" data-icon="inline-start" />
          Settings
        </Button>
        {onOpenGallery ? (
          <Button
            aria-current={activeScreen === "gallery" ? "page" : undefined}
            className={cn("w-full justify-start", activeScreen === "gallery" && "bg-surface-3 text-foreground")}
            onClick={onOpenGallery}
            variant="ghost"
          >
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
 * remote or the avatar hasn't loaded yet, so rows stay aligned. Monogram tiles are
 * tinted per project (unique across the list) so avatar-less sidebars stay scannable.
 */
export function ProjectAvatar({ project, className }: { project: ProjectSummary; className?: string }) {
  const avatar = useProjectAvatar(project.id);
  const { projects } = useProjectsContext();
  const tileClasses = useMemo(() => avatarTileClasses(projects), [projects]);
  const monogram = project.name.trim().charAt(0).toUpperCase() || "?";

  return (
    <div
      className={cn(
        "flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-md font-medium text-xs",
        avatar ? "bg-surface-3" : (tileClasses.get(project.id) ?? "bg-surface-3 text-muted-foreground"),
        className
      )}
    >
      {avatar ? <img alt="" className="size-full object-cover" src={avatar} /> : <span>{monogram}</span>}
    </div>
  );
}
