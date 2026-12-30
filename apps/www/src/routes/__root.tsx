import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";

import geistMono from "../assets/fonts/GeistMono.woff2?url";
import { BLOG_NAME, FEED_PATH } from "../blog/articles";
import { NotFoundPage } from "../home/not-found";

import "../styles/app.css";
import "../home/home.css";

/** Even from inside the stylesheet, the fonts can be a frame late. Asked for here, Chrome holds the first paint for them. */
const LOAD_FONTS = `for (const name of ["Host Grotesk Variable", "Geist Variable"]) document.fonts.load(\`1em "\${name}"\`)`;

/**
 * Chrome and Edge get the next page while someone points at its link, so it shows sooner after the click. Other browsers skip this.
 * Cloudflare's Speed Brain would do the same, but not for a page that a Worker answers. Links within the page and to markdown are left out.
 */
const PREFETCH = JSON.stringify({
  prefetch: [{ where: { selector_matches: 'a[href^="/"]:not([href$=".md"])' }, eagerness: "moderate" }],
});

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      // Without `viewport-fit`, Safari on iOS 26 cuts the page off above its bar, and fills the space around the bar with a solid color.
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      // Every page has a title of its own, so this one is only for an address without a page.
      { title: "Page not found | Branchkit" },
      { name: "theme-color", content: "#0f0f0e" },
    ],
    links: [
      // The PNG is for Google, which doesn't list SVG among the icons it can show in its results.
      { rel: "icon", type: "image/png", sizes: "96x96", href: "/favicon.png" },
      { rel: "icon", type: "image/svg+xml", sizes: "any", href: "/favicon.svg" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      // On every page, so a feed reader finds the feed at any address that someone gives it.
      { rel: "alternate", type: "application/rss+xml", title: BLOG_NAME, href: FEED_PATH },
      { rel: "preload", as: "font", type: "font/woff2", crossOrigin: "anonymous", href: geistMono },
    ],
    scripts: [{ children: LOAD_FONTS }, { type: "speculationrules", children: PREFETCH }],
  }),
  component: RootDocument,
  notFoundComponent: NotFoundPage,
});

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
