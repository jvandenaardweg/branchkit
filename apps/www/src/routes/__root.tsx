import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";

import geistMono from "../assets/fonts/GeistMono.woff2?url";

import "../styles/app.css";
import "../home/home.css";

/** Even from inside the stylesheet, the fonts can be a frame late. Asked for here, Chrome holds the first paint for them. */
const LOAD_FONTS = `for (const name of ["Host Grotesk Variable", "Geist Variable"]) document.fonts.load(\`1em "\${name}"\`)`;

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      // Without `viewport-fit`, Safari on iOS 26 cuts the page off above its bar, and fills the space around the bar with a solid color.
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { title: "Branchkit" },
      { name: "theme-color", content: "#0f0f0e" },
    ],
    links: [
      // The PNG is for Google, which doesn't list SVG among the icons it can show in its results.
      { rel: "icon", type: "image/png", sizes: "96x96", href: "/favicon.png" },
      { rel: "icon", type: "image/svg+xml", sizes: "any", href: "/favicon.svg" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      { rel: "preload", as: "font", type: "font/woff2", crossOrigin: "anonymous", href: geistMono },
    ],
    scripts: [{ children: LOAD_FONTS }],
  }),
  component: RootDocument,
  notFoundComponent: NotFound,
});

function NotFound() {
  return (
    <main className="lost">
      <h1>This page doesn’t exist.</h1>
      <a className="btn" href="/">
        Go to the homepage
      </a>
    </main>
  );
}

function RootDocument() {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        <Outlet />
        <Scripts />
      </body>
    </html>
  );
}
