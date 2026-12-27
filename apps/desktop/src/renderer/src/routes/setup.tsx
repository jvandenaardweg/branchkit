import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";

import { SetupWizard } from "../components/setup-wizard";
import { useOpenProjectNavigation } from "../hooks/projects-context";

export const Route = createFileRoute("/setup")({
  component: Setup,
});

function Setup() {
  const openProject = useOpenProjectNavigation();

  // Reaching setup means there is no active project (first run, or the last project was
  // just deleted). Clear main's active pointer so the tray + poll stop chasing a project
  // that is gone (a no-op when it is already null). `store.remove` doesn't do this itself.
  useEffect(() => {
    void window.api.projects.setActive(null);
  }, []);

  return <SetupWizard onDone={openProject} />;
}
