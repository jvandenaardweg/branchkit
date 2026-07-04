import { createFileRoute, Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { type PointerEvent, useRef, useState } from "react";
import { ProjectSidebar } from "../components/project-sidebar";
import { useProjectsContext } from "../hooks/projects-context";
import { usePersistedNumber } from "../hooks/use-persisted-number";
import { cn } from "../lib/cn";

const SIDEBAR_MIN = 180;
const SIDEBAR_MAX = 420;

export const Route = createFileRoute("/_shell")({
  component: Shell,
});

/** The sidebar shell: project switcher + resizable divider, with the active screen in the main pane. */
function Shell() {
  const navigate = useNavigate();
  const { projects } = useProjectsContext();
  // The highlighted project follows the URL; on non-project screens (settings/gallery) nothing is active.
  const activeId = useParams({ strict: false }).projectId ?? null;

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

  return (
    <div className={cn("relative flex h-screen bg-bg text-text", dragging && "select-none")} ref={shellRef}>
      <ProjectSidebar
        activeId={activeId}
        onAdd={() => navigate({ to: "/add" })}
        onEdit={(project) => navigate({ to: "/projects/$projectId/edit", params: { projectId: project.id } })}
        onOpenGallery={import.meta.env.DEV ? () => navigate({ to: "/gallery" }) : undefined}
        onOpenSettings={() => navigate({ to: "/settings" })}
        onSelect={(id) => navigate({ to: "/projects/$projectId", params: { projectId: id } })}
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
        <Outlet />
      </main>
    </div>
  );
}
