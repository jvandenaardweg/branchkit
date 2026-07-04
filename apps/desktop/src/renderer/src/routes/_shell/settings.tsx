import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AppSettings } from "../../components/app-settings";

export const Route = createFileRoute("/_shell/settings")({
  component: Settings,
});

function Settings() {
  const navigate = useNavigate();
  return <AppSettings onClose={() => navigate({ to: "/" })} />;
}
