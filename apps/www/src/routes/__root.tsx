import hostGrotesk from "@fontsource-variable/host-grotesk/files/host-grotesk-latin-wght-normal.woff2?url";
import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";

import geistMono from "../assets/fonts/GeistMono-Variable.woff2?url";
import { SITE } from "../home/commands";

import homeCss from "../home/home.css?url";
import appCss from "../styles/app.css?url";

const TITLE = "Branchkit: database branching for your local Postgres";
const DESCRIPTION = "A command-line tool for your local Postgres. Any git worktree can have its own copy of the database, data included.";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { name: "theme-color", content: "#0f0f0e" },
      { property: "og:type", content: "website" },
      { property: "og:url", content: `${SITE}/` },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:image", content: `${SITE}/og.png` },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "Git branches your code. Branchkit branches your database." },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      { rel: "canonical", href: `${SITE}/` },
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      ...[hostGrotesk, geistMono].map((href) => ({
        rel: "preload",
        as: "font",
        type: "font/woff2",
        crossOrigin: "anonymous" as const,
        href,
      })),
      { rel: "stylesheet", href: appCss },
      { rel: "stylesheet", href: homeCss },
    ],
  }),
  component: RootDocument,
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
