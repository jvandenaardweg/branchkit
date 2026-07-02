import { cn } from "../lib/cn";

/**
 * "General | Integrations" strip shared by the project edit form and the
 * Integrations view, so the two read as tabs of one project-settings screen.
 */
export function ProjectTabs({
  active,
  onOpenGeneral,
  onOpenIntegrations,
}: {
  active: "general" | "integrations";
  onOpenGeneral: () => void;
  onOpenIntegrations: () => void;
}) {
  const tab = (label: string, key: "general" | "integrations", onClick: () => void) => (
    <button
      className={cn("px-3 py-1.5", active === key ? "bg-panel-3 text-text" : "text-muted hover:text-text")}
      onClick={active === key ? undefined : onClick}
      type="button"
    >
      {label}
    </button>
  );
  return (
    <div className="flex w-fit items-center overflow-hidden rounded-lg border border-line bg-panel-2 text-xs">
      {tab("General", "general", onOpenGeneral)}
      {tab("Integrations", "integrations", onOpenIntegrations)}
    </div>
  );
}
