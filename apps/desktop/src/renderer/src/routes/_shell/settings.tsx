import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { APP_SECTIONS, type AppSection, AppSettings } from "../../components/app-settings";

// Exported so the generated route tree can name this route's search type (TS4023 otherwise).
export interface SettingsSearch {
  section: AppSection;
}

export const Route = createFileRoute("/_shell/settings")({
  validateSearch: (search: Record<string, unknown>): SettingsSearch => ({
    section: APP_SECTIONS.includes(search.section as AppSection) ? (search.section as AppSection) : "general",
  }),
  component: Settings,
});

function Settings() {
  const { section } = Route.useSearch();
  const navigate = useNavigate();

  return (
    <AppSettings
      onClose={() => navigate({ to: "/" })}
      onSectionChange={(next) => navigate({ to: "/settings", replace: true, search: { section: next } })}
      section={section}
    />
  );
}
