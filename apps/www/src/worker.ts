import start from "@tanstack/react-start/server-entry";

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

/** Runs for every page and for paths without a file. Agents that ask for markdown get the .md file of a page at the page's own address. */
export default {
  async fetch(request: Request, env: Env) {
    const { origin, pathname } = new URL(request.url);

    // No browser asks for markdown. Claude Code lists it before HTML without weights, so being listed is enough.
    if (request.headers.get("accept")?.includes("text/markdown")) {
      const markdown = await env.ASSETS.fetch(new Request(`${origin}${pathname === "/" ? "/index" : pathname}.md`, request));

      if (markdown.status !== 404) {
        return markdown;
      }
    }

    const page = await env.ASSETS.fetch(request);

    // The build prerenders the pages through this Worker, when there are no files for them yet.
    return page.status === 404 ? start.fetch(request) : page;
  },
};
