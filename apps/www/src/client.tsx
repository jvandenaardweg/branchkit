import { StartClient } from "@tanstack/react-start/client";
import { StrictMode, startTransition } from "react";
import { hydrateRoot } from "react-dom/client";

import { whenLoaded } from "./scripts";

// The styles are in the page itself (`inlineCss` in vite.config.ts), so it can do without the same ones in a file.
addEventListener("vite:preloadError", (event) => event.preventDefault());

// TanStack Start finds this file by its name. Its own version doesn't wait for the scripts, and shows "Something went wrong!" instead of
// the page when one is missing. A prerendered page without scripts still has all of its text and links.
void whenLoaded(() =>
  startTransition(() => {
    hydrateRoot(
      document,
      <StrictMode>
        <StartClient />
      </StrictMode>
    );
  })
);
