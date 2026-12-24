import { startHome } from "./home/start";

/** All the JavaScript that visitors get. The pages are finished HTML, so React isn't sent to the browser. */
if (import.meta.env.DEV && location.pathname === "/library") {
  // The only page that does need React, and only the dev server has it.
  const [{ StartClient }, { hydrateRoot }] = await Promise.all([import("@tanstack/react-start/client"), import("react-dom/client")]);
  hydrateRoot(document, <StartClient />);
} else if (location.pathname === "/") {
  startHome();
}
