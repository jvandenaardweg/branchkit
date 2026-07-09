import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";

import { GalleryScreen } from "../../components/gallery-screen";

export const Route = createFileRoute("/_shell/gallery")({
  // Dev-only screen — the sidebar hides its entry in production, and a direct URL is bounced.
  beforeLoad: () => {
    if (!import.meta.env.DEV) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: Gallery,
});

function Gallery() {
  const navigate = useNavigate();
  return <GalleryScreen onClose={() => navigate({ to: "/" })} />;
}
