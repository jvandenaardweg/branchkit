import { SegmentedControl } from "./ui/segmented-control";

export type ProjectTab = "general" | "integrations";

/**
 * "General | Integrations" strip shared by the project edit form and the
 * Integrations view, so the two read as tabs of one project-settings screen.
 * `onSelect` fires only for the non-active tab.
 */
export function ProjectTabs({ active, onSelect }: { active: ProjectTab; onSelect: (tab: ProjectTab) => void }) {
  return (
    <SegmentedControl
      onValueChange={onSelect}
      options={[
        { label: "General", value: "general" },
        { label: "Integrations", value: "integrations" },
      ]}
      value={active}
    />
  );
}
