import start from "@tanstack/react-start/server-entry";

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

/** Runs for the homepage and for paths without a file. Agents that ask for markdown get public/index.md at the homepage's own address. */
export default {
  async fetch(request: Request, env: Env) {
    const { origin, pathname } = new URL(request.url);

    if (pathname === "/") {
      // No browser asks for markdown. Claude Code lists it before HTML without weights, so being listed is enough.
      const markdown = request.headers.get("accept")?.includes("text/markdown");
      const page = await env.ASSETS.fetch(markdown ? new Request(`${origin}/index.md`, request) : request);

      // The build prerenders the homepage through this Worker, when there is no file for it yet.
      if (page.status !== 404) {
        return page;
      }
    }

    return start.fetch(request);
  },
};
