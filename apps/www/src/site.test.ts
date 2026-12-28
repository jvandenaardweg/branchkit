/** The site as the build renders it, and what the Worker answers. */
import { readdirSync, readFileSync } from "node:fs";

import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ABOUT } from "./about/about";
import { ALL, ARTICLES, AUTHOR, BLOG, dayOf } from "./blog/articles";
import { INSTALL, INSTALLS, PROMPT, REPO, SITE } from "./home/commands";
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

/** The author, as every page names them. All of them mean the same person. */
const author = {
  "@id": `${SITE}/#author`,
  name: "Jordy van den Aardweg",
  url: `${SITE}/blog/author`,
  sameAs: ["https://github.com/jvandenaardweg", "https://www.linkedin.com/in/jvandenaardweg/"],
};

const publisher = { "@type": "Organization", name: "Branchkit", logo: `${SITE}/apple-touch-icon.png` };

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

    expect(structured(html)).toMatchObject([
      { "@type": "WebSite", publisher },
      { "@type": "SoftwareApplication", offers: { price: 0 }, author },
    ]);
  });

  it("links to the newest articles from the homepage", async () => {
    const html = await render("/");
    const [, block] = html.match(/<section class="from-blog"(.*?)<\/section>/) ?? [];

    expect(block).toContain('href="/blog"');
    const days = ALL.map(({ published }) => published);

    expect(days).toEqual(days.toSorted().toReversed());
    const newest = ALL.slice(0, 3);

    expect([...block.matchAll(/href="\/blog\/(.*?)"/g)].map(([, slug]) => slug)).toEqual(newest.map(({ slug }) => slug));

    for (const { title } of newest) {
      expect(block).toContain(`<h3>${title}</h3>`);
    }
  });

  it("has links in the top bar that work without a script", async () => {
    for (const path of ["/", "/blog"]) {
      const [, links] = (await render(path)).match(/<noscript>(.*?)<\/noscript>/) ?? [];
      const found = [...links.matchAll(/href="(.*?)">(.*?)</g)].map(([, href, name]) => [name, href]);

      expect(found).toEqual([
        ["Docs", expect.stringContaining(REPO)],
        ["Blog", "/blog"],
        ["GitHub", REPO],
      ]);
    }
  });

  it("lists every article under /blog", async () => {
    const html = await render("/blog");

    expect(html).toContain(`<link rel="canonical" href="${SITE}/blog"/>`);
    expect(html).toContain(`<meta property="og:image" content="${SITE}/og/blog.png"/>`);
    expect(html).toContain(`<meta property="og:image:alt" content="Branchkit blog: ${BLOG.description}"/>`);
    expect(structured(html)).toMatchObject([{ "@type": "Blog" }]);

    for (const { slug, title } of ALL) {
      expect(html).toContain(`href="/blog/${slug}"`);
      expect(html).toContain(`<h2>${title}</h2>`);
    }
  });

  it.each(ALL)("says what the article $slug is, who wrote it and when", async ({ slug, title, published, updated }) => {
    const html = await render(`/blog/${slug}`);

    expect(html.match(/<title>(.*?)<\/title>/)?.[1]).toBe(title);
    expect(html).toContain(`<link rel="canonical" href="${SITE}/blog/${slug}"/>`);
    expect(html).toContain('<meta property="og:type" content="article"/>');
    const image = `${SITE}/og/${slug}.png`;

    expect(html).toContain(`<meta property="og:image" content="${image}"/>`);

    for (const date of [published, updated]) {
      expect(date).toMatch(/^\d{4}(-\d\d){2}T\d\d(:\d\d){2}[+-]\d\d:\d\d$/);
    }

    expect(Date.parse(updated)).toBeGreaterThanOrEqual(Date.parse(published));
    expect(html).toContain(`<time dateTime="${published}">${dayOf(published)}</time>`);
    expect(html).toContain(`<meta property="og:image:alt" content="${title}, by Jordy van den Aardweg"/>`);
    expect(html).toContain(`<meta property="article:published_time" content="${published}"/>`);
    expect(html).toContain(`<meta property="article:modified_time" content="${updated}"/>`);
    // The name is a link to the author's page: below the title and at the end.
    expect(html).toContain(`<meta property="article:author" content="${author.url}"/>`);
    expect(html.split(`<a href="/blog/author" rel="author">${author.name}</a>`)).toHaveLength(3);

    expect(structured(html)).toMatchObject([
      { "@type": "BlogPosting", headline: title, datePublished: published, dateModified: updated, image, author, publisher },
      { "@type": "BreadcrumbList" },
    ]);

    // What the contents link to is there.
    const [, contents] = html.match(/<nav class="graph"(.*?)<\/nav>/) ?? [];
    const links = [...contents.matchAll(/href="#(.*?)"/g)].map(([, id]) => id);
    const headings = [...html.matchAll(/<h[23] id="(.*?)"/g)].map(([, id]) => id);

    expect(headings).toEqual([...links, "h-close"]);
    // The two ways through the article are links to parts of it, and the part about Branchkit begins on green.
    const [, ways] = html.match(/<nav class="ways"(.*?)<\/nav>/) ?? [];

    expect(headings).toEqual(expect.arrayContaining([...ways.matchAll(/href="#(.*?)"/g)].map(([, id]) => id)));
    expect(html).toMatch(/<div class="opening own"><p class="name">.*?<\/p>\s*<h2 id="branchkit"/s);
    // Every article starts with its answer, as bullets.
    const [, text] = html.split('<div class="cell prose">');

    // And offers both ways to install Branchkit, in the same words.
    for (const { name, button } of Object.values(INSTALLS)) {
      expect(text).toContain(`</svg>${name}</p>`);
      expect(text).toContain(`>${button}</button>`);
    }

    // Only another site opens in a new tab.
    const newTabs = [...text.matchAll(/<a [^>]*target="_blank"[^>]*>/g)].map(([link]) => link.match(/href="(.*?)"/)?.[1]);

    expect(newTabs.filter((href) => !href?.startsWith("https://"))).toEqual([]);
    expect(text.replaceAll("<!-- -->", "").trim()).toMatch(/^<h2 id="takeaways".*?<\/h2>\s*<ul>/s);
  });

  it("says who the author is, for people and for search engines, with every article", async () => {
    const html = await render("/blog/author");

    expect(html.match(/<title>(.*?)<\/title>/)?.[1]).toBe("Jordy van den Aardweg, creator of Branchkit");
    expect(html).toContain(`<link rel="canonical" href="${author.url}"/>`);
    expect(html).toContain('<meta property="og:type" content="profile"/>');
    expect(html).toContain(`<meta property="og:image" content="${SITE}/og/author.png"/>`);
    expect(html).toContain(`<h1>${author.name}</h1><p>Creator of Branchkit</p>`);
    const [page, path] = structured(html);

    expect(page).toMatchObject({
      "@type": "ProfilePage",
      mainEntity: { "@type": "Person", ...author, alternateName: "jvandenaardweg", description: "Creator of Branchkit" },
      hasPart: ALL.map(({ slug, title, published }) => ({
        "@type": "BlogPosting",
        headline: title,
        url: `${SITE}/blog/${slug}`,
        datePublished: published,
        author: { "@id": author["@id"] },
      })),
    });

    // Google wants the whole address of the photo that is on the page.
    const { image } = page.mainEntity as { image: string };

    expect(image).toMatch(/^https:\/\/branchkit\.dev\/.+\.jpg$/);
    expect(html).toContain(`<img class="author" src="${image.slice(SITE.length)}" width="136" height="136" alt="${author.name}"/>`);
    expect(path).toMatchObject({ "@type": "BreadcrumbList", itemListElement: [{ item: `${SITE}/blog` }, { name: author.name }] });
    expect([...html.matchAll(/ a-card[^>]*href="\/blog\/(.*?)"/g)].map(([, slug]) => slug)).toEqual(ALL.map(({ slug }) => slug));
  });

  it("says what Branchkit is, who makes it and which version is the newest", async () => {
    const html = await render("/about");

    expect(html.match(/<title>(.*?)<\/title>/)?.[1]).toBe("About Branchkit: why it was built, and who makes it");
    expect(html).toContain(`<link rel="canonical" href="${SITE}/about"/>`);
    expect(html).toContain('<meta property="og:type" content="website"/>');
    expect(html).toContain(`<meta property="og:image" content="${SITE}/og/about.png"/>`);
    expect(html).toContain(`<meta property="og:image:alt" content="${ABOUT.title} ${ABOUT.what}"/>`);
    expect(html).toContain('<a href="/blog/author" rel="author">More about Jordy</a>');

    expect(structured(html)).toMatchObject([
      {
        "@type": "AboutPage",
        url: `${SITE}/about`,
        isPartOf: { "@id": `${SITE}/#website` },
        mainEntity: { ...publisher, description: ABOUT.what, founder: author },
      },
    ]);

    const { version } = JSON.parse(readFileSync(`${import.meta.dirname}/../../cli/package.json`, "utf-8"));
    const [, facts] = html.match(/<dl class="facts">(.*?)<\/dl>/) ?? [];

    expect([...facts.matchAll(/<dt>(.*?)<\/dt><dd>(?:<a [^>]*>)?([^<]*)/g)].map(([, name, value]) => [name, value])).toEqual([
      ["License", "Apache-2.0"],
      ["Runs on", "macOS and Linux"],
      ["Works with", "Postgres 13 to 19"],
      ["Newest version", version],
    ]);
  });

  it("links to the page about Branchkit from every page", async () => {
    for (const path of ["/", "/about", "/blog", "/blog/author", `/blog/${ALL[0].slug}`]) {
      const [, footer] = (await render(path)).match(/<footer(.*?)<\/footer>/s) ?? [];

      expect(footer).toContain('<a href="/about">About</a>');
    }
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

/** What the route of a file answers, which is what the build writes to that file. */
async function fileAt(path: string, type: string): Promise<string> {
  const { getRouter } = await import("./router");
  const route = getRouter().routesByPath[path as "/blog.md"];
  const { handlers } = route.options.server as unknown as { handlers: { GET: () => Response } };
  const answer = handlers.GET();

  expect(answer.headers.get("content-type")).toBe(type);

  return answer.text();
}

it("has every page in the sitemap, and says when an article last changed and when the lists got their newest one", async () => {
  const found = [
    ...(await fileAt("/sitemap.xml", "application/xml")).matchAll(/<url><loc>(.*?)<\/loc>(?:<lastmod>(.*?)<\/lastmod>)?<\/url>/g),
  ];

  const newest = ALL.map(({ published }) => published).toSorted((a, b) => Date.parse(b) - Date.parse(a))[0];

  expect(found.map(([, address, changed]) => [address, changed])).toEqual([
    [`${SITE}/`, undefined],
    [`${SITE}/about`, undefined],
    [`${SITE}/blog`, newest],
    [`${SITE}/blog/author`, newest],
    ...ALL.map(({ slug, updated }) => [`${SITE}/blog/${slug}`, updated]),
  ]);
});

describe("a page in markdown", () => {
  const markdownOf = (path: string): Promise<string> => fileAt(path, "text/markdown; charset=utf-8");

  /** The words, without tags, or without what makes it markdown. */
  const wordsOf = (html: string) =>
    html
      .split("<")
      .map((part) => part.slice(part.indexOf(">") + 1))
      .join("")
      .replaceAll("&#x27;", "'")
      .replaceAll("&quot;", '"')
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&")
      .replaceAll(/\s+/g, " ")
      .trim();

  const unmarked = (markdown: string) => markdown.replaceAll(/\]\([^)]+\)|[`\\[]/g, "").replaceAll(/\s+/g, " ");

  it("is linked from the page and its head", async () => {
    for (const path of ["/about", "/blog", "/blog/author", ...ALL.map(({ slug }) => `/blog/${slug}`)]) {
      const html = await render(path);

      expect(html).toContain(`<link rel="alternate" type="text/markdown" href="${path}.md"/>`);
      expect(html).toContain(`<a href="${path}.md">Markdown</a>`);
    }
  });

  it.each(["/blog.md", "/blog/author.md"])("lists every article in %s", async (path) => {
    const markdown = await markdownOf(path);

    for (const { slug, title, summary } of ALL) {
      expect(markdown).toContain(`## [${title}](${SITE}/blog/${slug}.md)`);
      expect(markdown).toContain(summary);
    }
  });

  it("says who the author is, and links to that from an article", async () => {
    const markdown = await markdownOf("/blog/author.md");

    expect(markdown).toMatch(/^# Jordy van den Aardweg\n\nCreator of Branchkit · \[GitHub\]\(.*?\) · \[LinkedIn\]\(.*?\)\n/);
    const [, story] = (await render("/blog/author")).match(/<p class="tale">(.*?)<\/p>/) ?? [];

    expect(story.length).toBeGreaterThan(100);
    expect(unmarked(markdown)).toContain(wordsOf(story));
    expect(await markdownOf(`/blog/${ALL[0].slug}.md`)).toContain(`By [Jordy van den Aardweg](${SITE}/blog/author.md), creator`);
  });

  it("has all the text of the page about Branchkit", async () => {
    const markdown = await markdownOf("/about.md");

    expect(markdown).toMatch(/^# One dev database wasn’t enough\.\n\nBranchkit gives /);
    expect(markdown).toContain(`By [${author.name}](${SITE}/blog/author.md), creator of Branchkit\n`);
    const [, main] = (await render("/about")).match(/<main id="main">(.*)<\/main>/s) ?? [];

    const parts = ["h1", "h2", "p", "dt", "dd"]
      .flatMap((tag) => [...main.matchAll(new RegExp(`<${tag}\\b[^>]*>(.*?)</${tag}>`, "gs"))])
      .map(([, part]) => wordsOf(part))
      // The author, who is a link in the markdown.
      .filter((part) => !part.startsWith(author.name));

    expect(parts).toHaveLength(17);
    const text = unmarked(markdown);

    expect(parts.filter((part) => !text.includes(part))).toEqual([]);
    // All the links too, and nothing of the components or the drawing.
    const links = [...main.matchAll(/ href="(https:.*?)"/g)].map(([, href]) => new URL(href).href);

    expect(links).toHaveLength(4);
    expect(links.filter((href) => !markdown.includes(`](${href})`))).toEqual([]);
    expect(markdown).not.toMatch(/<[A-Z/]|undefined|add-sale/);
  });

  it.each(ALL)("has all the text of the article $slug", async ({ slug, title, description }) => {
    const markdown = await markdownOf(`/blog/${slug}.md`);

    expect(markdown.split("\n").slice(0, 4)).toEqual([`# ${title}`, "", description, ""]);
    const html = await render(`/blog/${slug}`);
    const [, prose] = html.match(/<div class="cell prose">(.*)<section class="written-by"/s) ?? [];
    const text = unmarked(markdown);

    // An item of a list can have commands in it, which are a part of their own.
    const parts = ["h2", "h3", "p", "th", "td", "pre", "li"]
      .flatMap((tag) => [...prose.matchAll(new RegExp(`<${tag}\\b[^>]*>(.*?)</${tag}>`, "gs"))])
      .map((found) => found[1])
      .filter((part) => !/<(?:p|pre)\b/.test(part))
      .map(wordsOf);

    expect(parts.length).toBeGreaterThan(50);

    expect(markdown).toContain(
      `## Written by ${AUTHOR.name}\n\nAt [Promptwatch](https://promptwatch.com), where I’m the founding engineer, `
    );

    expect(html).toMatch(/<p>At <a [^>]*href="https:\/\/promptwatch\.com"[^>]*>Promptwatch<\/a>, where I’m the founding engineer, /);
    expect(parts.filter((part) => !text.includes(unmarked(part)))).toEqual([]);
    // Nothing is left of the components, the comments or the colors of the terminal.
    expect(markdown).not.toMatch(/<[A-Z/]|\{\/\*|export const|undefined|\\e\[/);
    expect(markdown).not.toContain("\u001B");

    for (const { name, text: what } of Object.values(INSTALLS)) {
      expect(text).toContain(unmarked(`${name}: \`\`\`${what === INSTALL ? "sh" : ""} ${what} \`\`\``));
    }

    // A link to a part of the article also works from a file.
    expect(markdown).not.toContain("](#");
  });

  it.each(ALL)("ends $slug with the same articles to read next as its page, and the index", async ({ slug }) => {
    const html = await render(`/blog/${slug}`);
    const [, cards] = html.split("<h2>Read next</h2>");
    const next = [...cards.matchAll(/ a-card" href="\/blog\/([^"]+)"/g)].map(([, found]) => ALL.find((other) => other.slug === found));

    expect(next.length).toBeGreaterThan(0);
    const markdown = await markdownOf(`/blog/${slug}.md`);
    const [, end] = markdown.split("\n\n## Read next\n\n");
    const lines = end.trimEnd().split("\n");

    expect(lines.pop()).toBe(`- [All articles](${SITE}/blog.md)`);
    expect(lines).toEqual(next.map((other) => `- [${other?.title}](${SITE}/blog/${other?.slug}.md): ${other?.summary}`));
  });

  it("keeps characters that mean something in markdown", async () => {
    const text = {
      default: () => [
        createElement("p", null, "3 * 4 * 5 is [not] a _link_"),
        createElement("Table", { caption: "a | b", head: [], rows: [[createElement("code", null, "x | y")]] } as object),
        createElement("ol", null, createElement("li", null, createElement("p", null, "First"), createElement("pre", null, "one\n\ntwo\n"))),
      ],
      contents: [],
    };

    const { articleMarkdown } = await import("./blog/markdown");
    const changed = { ...ARTICLES.worktrees, published: "2027-01-12T00:30:00+01:00", updated: "2027-05-20T23:30:00-05:00" };
    const markdown = articleMarkdown(changed, text as unknown as typeof import("*.mdx"));

    expect(markdown).toContain("creator of Branchkit · Published on 12 January 2027 · Updated on 20 May 2027\n");
    const same = articleMarkdown({ ...changed, updated: changed.published }, text as unknown as typeof import("*.mdx"));

    expect(same).toContain("creator of Branchkit · Published on 12 January 2027\n");
    expect(markdown).toContain(String.raw`3 \* 4 \* 5 is \[not\] a \_link\_`);
    expect(markdown).toContain("| a \\| b |\n| --- |\n| `x \\| y` |");
    expect(markdown).toContain("1. First\n\n   ```\n   one\n\n   two\n   ```\n");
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

it("has the install command and the prompt in commands.ts only, so they are the same everywhere", () => {
  const files = readdirSync(import.meta.dirname, { recursive: true, encoding: "utf-8" }).filter((file) => /\.(?:tsx?|mdx)$/.test(file));

  expect(files).toContain("home/commands.ts");

  const typed = files.filter((file) =>
    /curl -fsSL|Install the branchkit CLI/.test(readFileSync(`${import.meta.dirname}/${file}`, "utf-8"))
  );

  expect(typed.toSorted()).toEqual(["home/commands.ts", "site.test.ts"]);
});
