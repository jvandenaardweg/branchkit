import { cn } from "../lib/cn";

export type ProjectTab = "general" | "integrations";

/**
 * "General | Integrations" strip shared by the project edit form and the
 * Integrations view, so the two read as tabs of one project-settings screen.
 * `onSelect` fires only for the non-active tab.
 */
export function ProjectTabs({ active, onSelect }: { active: ProjectTab; onSelect: (tab: ProjectTab) => void }) {
  const tab = (label: string, key: ProjectTab) => (
    <button
      className={cn("px-3 py-1.5", active === key ? "bg-panel-3 text-text" : "text-muted hover:text-text")}
      onClick={active === key ? undefined : () => onSelect(key)}
      type="button"
    >
      {label}
    </button>
  );
  return (
    <div className="flex w-fit items-center overflow-hidden rounded-lg border border-line bg-panel-2 text-xs">
      {tab("General", "general")}
      {tab("Integrations", "integrations")}
    </div>
  );
}
