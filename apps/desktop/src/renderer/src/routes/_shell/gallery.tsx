import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

// Statically-dead in production: Vite replaces import.meta.env.DEV with false,
// so Rollup eliminates the whole branch INCLUDING the dynamic import — the
// gallery (which renders every design-system primitive) never enters the prod
// bundle and no runtime chunk is emitted (no file:// lazy-chunk concern). The
// beforeLoad redirect below stays as the runtime guard for a typed URL in dev.
const GalleryScreen = import.meta.env.DEV
  ? lazy(() => import("../../components/gallery-screen").then((m) => ({ default: m.GalleryScreen })))
  : () => null;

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

  return (
    <Suspense fallback={null}>
      <GalleryScreen onClose={() => navigate({ to: "/" })} />
    </Suspense>
  );
}
