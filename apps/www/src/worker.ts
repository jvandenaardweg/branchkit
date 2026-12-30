interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

const noMarkdown = (origin: string) =>
  new Response(`# Page not found\n\nThere is no page at this address. All pages are listed in ${origin}/llms.txt\n`, {
    status: 404,
    headers: { "content-type": "text/markdown; charset=utf-8", vary: "Accept" },
  });

/** Runs for every page and for paths without a file. Agents that ask for markdown get the .md file of a page at the page's own address. */
export default {
  async fetch(request: Request, env: Env) {
    const { origin, pathname } = new URL(request.url);
    // No browser asks for markdown. Claude Code lists it before HTML without weights, so being listed is enough.
    const wantsMarkdown = request.headers.get("accept")?.includes("text/markdown");

    if (wantsMarkdown) {
      const markdown = await env.ASSETS.fetch(new Request(`${origin}${pathname === "/" ? "/index" : pathname}.md`, request));

      if (markdown.status !== 404) {
        return markdown;
      }
    }

    const page = await env.ASSETS.fetch(request);

    if (page.status !== 404) {
      return page;
    }

    // The build prerenders the pages through this Worker, when there are no files for them yet. It's a lot of code that the live site only
    // needs for an address that doesn't exist, so a Worker that starts doesn't wait for it.
    const { default: start } = await import("@tanstack/react-start/server-entry");
    const rendered = await start.fetch(request);

    // It answers 406 when only markdown is asked for, which doesn't say that there is no such page.
    return wantsMarkdown && [404, 406].includes(rendered.status) ? noMarkdown(origin) : rendered;
  },
};
