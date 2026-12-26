/** The site as the build renders it, and what the Worker answers. */
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ARTICLES } from "./blog/articles";
import { INSTALL, PROMPT, SITE } from "./home/commands";
import worker from "./worker";

const start = vi.hoisted(() => ({ fetch: vi.fn<(request: Request) => Promise<Response>>() }));
vi.mock("@tanstack/react-start/server-entry", () => ({ default: start }));

async function render(path: string): Promise<string> {
  vi.resetModules();
  const { getRouter } = await import("./router");
  const router = getRouter();
  router.update({ history: createMemoryHistory({ initialEntries: [path] }) });
  await router.load();
  return renderToString(createElement(RouterProvider, { router }));
}

/** What a page tells search engines about itself. */
function structured(html: string): Record<string, unknown>[] {
  const [, data] = html.match(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/) ?? [];
  return JSON.parse(data)["@graph"];
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("a page", () => {
  it("tells search engines and link previews what the homepage is", async () => {
    const html = await render("/");
    expect(html.match(/<title>(.*?)<\/title>/)?.[1]).toBe("Branchkit: database branching for your local Postgres");
    expect(html).toContain(`<link rel="canonical" href="${SITE}/"/>`);
    expect(html).toContain('<link rel="alternate" type="text/markdown" href="/index.md"/>');
    expect(html).toContain(`<meta property="og:image" content="${SITE}/og.png"/>`);
    expect(structured(html)).toMatchObject([{ "@type": "WebSite" }, { "@type": "SoftwareApplication", offers: { price: 0 } }]);
  });

  it("lists every article under /blog", async () => {
    const html = await render("/blog");
    expect(html).toContain(`<link rel="canonical" href="${SITE}/blog"/>`);
    expect(structured(html)).toMatchObject([{ "@type": "Blog" }]);
    for (const { slug, title } of Object.values(ARTICLES)) {
      expect(html).toContain(`href="/blog/${slug}"`);
      expect(html).toContain(`<h2>${title}</h2>`);
    }
  });

  it.each(Object.values(ARTICLES))("says what the article $slug is, who wrote it and when", async ({ slug, title, published, updated }) => {
    const html = await render(`/blog/${slug}`);
    expect(html.match(/<title>(.*?)<\/title>/)?.[1]).toBe(title);
    expect(html).toContain(`<link rel="canonical" href="${SITE}/blog/${slug}"/>`);
    expect(html).toContain('<meta property="og:type" content="article"/>');
    const author = { name: "Jordy van den Aardweg" };
    expect(structured(html)).toMatchObject([
      { "@type": "Article", headline: title, datePublished: published, dateModified: updated, author },
      { "@type": "BreadcrumbList" },
    ]);
    // What the contents link to is there.
    const [, contents] = html.match(/<nav class="graph"(.*?)<\/nav>/) ?? [];
    const links = [...contents.matchAll(/href="#(.*?)"/g)].map(([, id]) => id);
    const headings = [...html.matchAll(/<h[23] id="(.*?)"/g)].map(([, id]) => id);
    expect(headings).toEqual([...links, "h-close"]);
    // Without an empty line above a list in a <Figure>, the formatter makes it one line, with one number.
    for (const [figure] of html.matchAll(/<figure.*?<\/figure>/gs)) {
      expect(figure.match(/<li>/g)?.length).toBeGreaterThan(1);
    }
    // The two ways through the article are links to parts of it, and the part about Branchkit begins on green.
    const [, ways] = html.match(/<nav class="ways"(.*?)<\/nav>/) ?? [];
    expect(headings).toEqual(expect.arrayContaining([...ways.matchAll(/href="#(.*?)"/g)].map(([, id]) => id)));
    expect(html).toMatch(/<div class="opening own"><p class="name">.*?<\/p>\s*<h2 id="branchkit"/s);
    // Every article starts with its answer, as bullets.
    const [, text] = html.split('<div class="cell prose">');
    expect(text.replaceAll("<!-- -->", "").trim()).toMatch(/^<h2 id="takeaways".*?<\/h2>\s*<ul>/s);
  });

  it("says that it doesn't exist, and does not pass for the homepage then", async () => {
    const html = await render("/nowhere");
    expect(html).toContain("This page doesn’t exist.");
    expect(html).toContain("<title>Branchkit</title>");
    expect(html).not.toContain("canonical");
  });

  it("shows the library on the dev server only", async () => {
    expect(await render("/library")).toContain("Pictures for the cards on the website");
    vi.stubEnv("DEV", false);
    expect(await render("/library")).toContain("This page doesn’t exist.");
  });
});

describe("the Worker", () => {
  /** What is in public/ and what the build made. */
  function assets(files: Record<string, string>) {
    const fetch = vi.fn(async (request: Request) => {
      const text = files[new URL(request.url).pathname];
      return text === undefined ? new Response(null, { status: 404 }) : new Response(text);
    });
    return { ASSETS: { fetch } };
  }
  const site = { "/": "the page", "/index.md": "the markdown" };
  const ask = async (path: string, accept?: string, files: Record<string, string> = site): Promise<string> => {
    start.fetch.mockResolvedValue(new Response("rendered"));
    const request = new Request(`${SITE}${path}`, { headers: accept ? { accept } : {} });
    return (await worker.fetch(request, assets(files))).text();
  };

  it("answers the homepage in HTML, and in markdown for who asks for that", async () => {
    expect(await ask("/")).toBe("the page");
    expect(await ask("/", "text/html,application/xhtml+xml,*/*;q=0.8")).toBe("the page");
    // As Claude Code asks.
    expect(await ask("/", "text/markdown, text/html, */*")).toBe("the markdown");
    expect(await ask("/?ref=x", "text/markdown")).toBe("the markdown");
    expect(start.fetch).not.toHaveBeenCalled();
  });

  it("renders the homepage while the build has no file for it yet, and any other path", async () => {
    expect(await ask("/", undefined, {})).toBe("rendered");
    expect(await ask("/nowhere", "text/markdown")).toBe("rendered");
  });
});

it("gives agents a prompt that has the install command in it", () => {
  expect(PROMPT).toContain(`\`${INSTALL}\``);
});
