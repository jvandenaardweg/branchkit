import { createFileRoute } from "@tanstack/react-router";

import { ALL } from "../blog/articles";
import { feedOf } from "../blog/feed";

export const Route = createFileRoute("/feed.xml")({
  server: { handlers: { GET: () => new Response(feedOf(ALL), { headers: { "content-type": "application/rss+xml; charset=utf-8" } }) } },
});
