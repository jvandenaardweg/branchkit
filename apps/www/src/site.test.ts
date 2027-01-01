/** The site as the build renders it, and what the Worker answers. */
import { existsSync, readdirSync, readFileSync } from "node:fs";

import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import config from "../cloudflare.config";
import { ABOUT } from "./about/about";
import { ALL, ARTICLES, AUTHOR, BLOG, dayOf } from "./blog/articles";
import { ALL_PAGES, curly, fileOf, imageName, linkOf, markdownOf, PAGES } from "./docs/pages";
import { INSTALL, INSTALLS, PROMPT, REPO, SITE } from "./home/commands";
import worker from "./worker";

const start = vi.hoisted(() => ({ fetch: vi.fn<(request: Request) => Promise<Response>>() }));

vi.mock("@tanstack/react-start/server-entry", () => ({ default: start }));

/** With the time and its zone, as search engines read it. */
const DATE = /^\d{4}(-\d\d){2}T\d\d(:\d\d){2}[+-]\d\d:\d\d$/;

async function render(path: string): Promise<string> {
  vi.resetModules();
  const { getRouter } = await import("./router");
  const router = getRouter();

  router.update({ history: createMemoryHistory({ initialEntries: [path] }) });
  await router.load();

  return renderToString(createElement(RouterProvider, { router }));
}

const textOf = (html: string) => html.split(/<[^>]*>/).join("");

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

  it("has the steps to start in an ordered list, and the links of the footer in a menu of their own", async () => {
    const html = await render("/");
    const [, steps] = html.match(/<section id="start".*?<ol class="cards" role="list">(.*?)<\/ol>/s) ?? [];

    expect([...steps.matchAll(/<code>branchkit (\w+)/g)].map(([, command]) => command)).toEqual(["init", "new", "run"]);
    const [, links] = html.match(/<footer class="cell foot"><span>Branchkit<\/span><nav aria-label="Footer">(.*?)<\/nav><\/footer>/) ?? [];

    expect(links).toContain('<a href="/blog">Blog</a>');
  });

  it("keeps the two answers to the question of an agent apart, for who reads only the text", async () => {
    const [, agents] = (await render("/")).match(/<section id="agents"(.*?)<\/section>/s) ?? [];
    const text = textOf(agents);

    expect(text).toContain("They work side by side. They share one.");
    expect(text).toContain("One can fail. One fails, all stop.");
  });

  it("has links in the top bar that work without a script", async () => {
    for (const path of ["/", "/blog", "/docs"]) {
      const [, links] = (await render(path)).match(/<noscript>(.*?)<\/noscript>/) ?? [];
      const found = [...links.matchAll(/href="(.*?)">(.*?)</g)].map(([, href, name]) => [name, href]);

      expect(found).toEqual([
        ["Docs", "/docs"],
        ["Blog", "/blog"],
        ["GitHub", REPO],
      ]);
    }
  });

  it("lets the browser get the next page while someone points at its link", async () => {
    for (const path of ["/", "/docs", "/blog"]) {
      const [, rules] = (await render(path)).match(/<script type="speculationrules"[^>]*>(.*?)<\/script>/) ?? [];

      expect(JSON.parse(rules).prefetch).toMatchObject([{ eagerness: "moderate" }]);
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
      expect(date).toMatch(DATE);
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
    const [, contents] = html.match(/<nav class="graph fades"(.*?)<\/nav>/) ?? [];
    const links = [...contents.matchAll(/href="#(.*?)"/g)].map(([, id]) => id);
    const headings = [...html.matchAll(/<h[23] id="(.*?)"/g)].map(([, id]) => id);

    expect(headings).toEqual([...links, "h-close"]);
    // The two ways through the article are links to parts of it, and the part about Branchkit begins on green.
    const [, ways] = html.match(/<nav class="ways[^"]*"(.*?)<\/nav>/) ?? [];

    expect(headings).toEqual(expect.arrayContaining([...ways.matchAll(/href="#(.*?)"/g)].map(([, id]) => id)));
    expect(html).toMatch(/<div class="opening own"><p class="name[^"]*">.*?<\/p>\s*<h2 id="branchkit"/s);
    // Every article starts with its answer, as bullets.
    const [, text] = html.split(/<div class="cell text prose[^"]*">/);

    // And offers both ways to install Branchkit, in the same words.
    for (const { name, button } of Object.values(INSTALLS)) {
      expect(text).toContain(`</svg>${name}</p>`);
      expect(text).toContain(`>${button}</button>`);
    }

    // A caption says what the table is for, and doesn't repeat the name of a column.
    const tables = [...text.matchAll(/<table><caption>(.*?)<\/caption>.*?<\/table>/gs)];

    expect(tables).toHaveLength(text.split("<table").length - 1);

    for (const [table, caption] of tables) {
      expect(table).not.toContain(`<th scope="col">${caption}</th>`);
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
    for (const path of ["/", "/about", "/docs", "/blog", "/blog/author", `/blog/${ALL[0].slug}`]) {
      const [, footer] = (await render(path)).match(/<footer(.*?)<\/footer>/s) ?? [];

      expect(footer).toContain('<a href="/about">About</a>');
    }
  });

  it("says that it doesn't exist, and does not pass for the homepage then", async () => {
    const html = await render("/nowhere");

    expect(html).toContain("This page doesn’t exist.");
    expect(html).toContain("<title>Page not found | Branchkit</title>");
    expect(html).not.toContain("canonical");

    // Without a script too, there is a way on.
    for (const href of ["/", "/blog"]) {
      expect(html).toContain(`<a class="cell exit" href="${href}">`);
    }
  });

  it.each(["/", "/blog", `/blog/${ALL[0].slug}`, "/blog/author", "/docs/merge", "/nowhere"])(
    "has a space between a title and its description in every link of %s",
    async (path) => {
      const html = (await render(path)).replaceAll("<!-- -->", "");
      const links = [...html.matchAll(/<a [^>]*>(.*?)<\/a>/gs)].map(([, link]) => link);

      expect(links.filter((link) => /[\p{L}\p{N}.?!”](?:<[^>]*>)+[\p{L}\p{N}“]/u.test(link))).toEqual([]);
    }
  );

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
    ...ALL_PAGES.map(({ path, updated }) => [SITE + path, updated]),
    ...ALL.map(({ slug, updated }) => [`${SITE}/blog/${slug}`, updated]),
  ]);
});

describe("the docs", () => {
  const folder = `${import.meta.dirname}/../../../docs`;
  const source = (file: string) => readFileSync(`${folder}/${file}`, "utf-8");
  const idsOf = (html: string, headings = /<h[234] id="(.*?)"/g) => [...html.matchAll(headings)].map(([, id]) => id);
  /** Every page is made once, as each time takes a new copy of the whole website. */
  const pages = new Map<string, Promise<string>>();

  const htmlOf = (path: string) => {
    const html = pages.get(path) ?? render(path);

    pages.set(path, html);

    return html;
  };

  const files = readdirSync(folder).filter((file) => file.endsWith(".md") && file !== "license.md");

  it("have every file in docs/ but the license, once", () => {
    expect(ALL_PAGES.map(fileOf).toSorted()).toEqual(files.toSorted());
    expect(Object.values(PAGES)).toHaveLength(ALL_PAGES.length);

    // As much as a result in Google shows.
    for (const { path, title, description } of ALL_PAGES) {
      expect(title.length, path).toBeLessThanOrEqual(60);
      expect(description.length, path).toBeGreaterThan(100);
      expect(description.length, path).toBeLessThanOrEqual(158);
    }

    expect(new Set(ALL_PAGES.map(({ title }) => title)).size).toBe(ALL_PAGES.length);
  });

  it.each(ALL_PAGES)("say what $path is, and where it is in the docs", async (page) => {
    const { path, name, title, description, updated } = page;
    const html = await htmlOf(path);
    const [, heading] = source(fileOf(page)).match(/^# (.+)/) ?? [];

    expect(updated).toMatch(DATE);

    expect(html.match(/<title>(.*?)<\/title>/)?.[1]).toBe(title);
    expect(html.match(/<h1>(.*?)<\/h1>/)?.[1]).toBe(heading.replaceAll("'", "’"));
    expect(html).toContain(`<link rel="canonical" href="${SITE}${path}"/>`);
    expect(html).toContain(`<link rel="alternate" type="text/markdown" href="${path}.md"/>`);
    expect(html).toContain(`<a href="${path}.md">Markdown</a>`);
    expect(html).toContain(`<meta property="og:image" content="${SITE}/og/${imageName(page)}.png"/>`);
    const [article, breadcrumbs] = structured(html);

    expect(article).toMatchObject({ "@type": "TechArticle", headline: title, description, dateModified: updated, publisher });

    if (page === PAGES.start) {
      expect(breadcrumbs).toBeUndefined();
    } else {
      expect(breadcrumbs).toMatchObject({ "@type": "BreadcrumbList", itemListElement: [{ name: "Docs", item: `${SITE}/docs` }, { name }] });
    }

    // The menu has every page, and says which one this is.
    const [, menu] = html.match(/<nav class="doc-menu fades"(.*?)<\/nav>/) ?? [];

    expect([...menu.matchAll(/<a href="(.*?)"/g)].map(([, href]) => href)).toEqual(ALL_PAGES.map((other) => other.path));
    expect(menu.match(/<a href="([^"]*)" aria-current="page">/)?.[1]).toBe(path);
    // What the contents link to is there.
    const [, contents] = html.match(/<nav class="graph fades"(.*?)<\/nav>/) ?? [];

    // A smaller heading is not in the contents.
    expect(idsOf(html, /<h[23] id="(.*?)"/g)).toEqual([
      ...[...contents.matchAll(/href="#(.*?)"/g)].map(([, id]) => id),
      // How to install it is only at the end of the first page.
      ...(page === PAGES.start ? ["h-close"] : []),
    ]);
  });

  it("keep code in the contents as code", async () => {
    const [, contents] = (await htmlOf("/docs/clean-up")).match(/<nav class="graph fades"(.*?)<\/nav>/) ?? [];

    expect(contents).toContain("<span>Let <code>new</code> clean up by itself</span>");
  });

  it("let a sentence from a terminal go on below itself, and not a line with columns", async () => {
    // The parts of a line that have a color are in a tag of their own.
    const lineOf = (html: string, text: string) =>
      [...html.matchAll(/<span class="(line[^"]*)"[^>]*>.*/g)].find(([line]) =>
        line
          .split(/<[^>]*>/)
          .join("")
          .startsWith(text)
      )?.[1];

    const html = await htmlOf("/docs/find-branches");

    expect(lineOf(html, "├─ ● shop_dev_add_sale")).toBe("line columns");
    expect(lineOf(html, "Not listed:")).toBe("line");
    // What starts to the right goes on to the right of that.
    expect(await htmlOf("/docs/json-output")).toContain('<span class="line" style="--starts:1ch">');
  });

  it("link to every command from the top of the part about its JSON", () => {
    const [, part] = source("json-output.md").match(/\n## What each command prints\n(.*?)\n## /s) ?? [];
    const [top, ...groups] = part.split("\n### ");

    const commands = groups.flatMap((group) =>
      [...group.matchAll(/^#### (.*)$/gm)].flatMap(([, heading]) =>
        [...heading.matchAll(/`(.*?)`/g)].map(([, command]) => `${command} #${heading.replaceAll(/[^\w -]/g, "").replaceAll(" ", "-")}`)
      )
    );

    expect(commands.length).toBeGreaterThan(25);
    expect([...top.matchAll(/\[`(.*?)`\]\((.*?)\)/g)].map(([, command, link]) => `${command} ${link}`)).toEqual(commands);
  });

  it("only link to pages, headings and files that exist, as do the articles", async () => {
    const known = new Set([...ALL_PAGES.map(({ path }) => path), "/", "/blog/author"]);
    const articles = new Set(ALL.map(({ slug }) => `/blog/${slug}`));

    for (const path of [...ALL_PAGES.map((page) => page.path), ...articles]) {
      const [, text] = (await htmlOf(path)).split('class="cell text prose');
      const links = [...text.split("</article>")[0].matchAll(/<a [^>]*href="(.*?)"/g)].map(([, href]) => href);

      for (const link of links) {
        const [address, id] = link.split("#");
        const [, inRepo] = address.match(/\/(?:blob|edit)\/main\/(.*)$/) ?? [];

        if (inRepo) {
          expect(existsSync(`${folder}/../${inRepo}`), `${path} links to ${link}`).toBe(true);
          // A page of the docs is on the website, and only its last link is to the file.
          expect(link.includes("/edit/") || !files.some((file) => inRepo === `docs/${file}`), `${path} links to ${link}`).toBe(true);
        } else if (!address.startsWith("https://")) {
          const to = address || path;

          expect(known.has(to) || articles.has(to), `${path} links to ${link}`).toBe(true);
          expect(id === undefined || idsOf(await htmlOf(to)).includes(id), `${path} links to ${link}`).toBe(true);
        }
      }
    }
  });

  it("have the pages and headings that the homepage links to", async () => {
    const [, main] = (await htmlOf("/")).match(/<main id="main">(.*?)<\/main>/s) ?? [];
    const links = [...main.matchAll(/<p class="more"><a href="(.*?)"/g)].map(([, href]) => href.split("#"));

    expect(links.map(([path]) => path)).toEqual([PAGES.checkpoints, PAGES.find, PAGES.compare, PAGES.merge].map(({ path }) => path));

    for (const [path, id] of links) {
      expect(id === undefined || idsOf(await htmlOf(path)).includes(id), `${path}#${id}`).toBe(true);
    }
  });

  it("have the headings that other pages and older releases link to", async () => {
    expect(idsOf(await htmlOf("/docs/merge"))).toContain("keep-jobs-from-running-twice");
    expect(idsOf(await htmlOf("/docs/install"))).toContain("uninstall-branchkit");
    expect(idsOf(await htmlOf("/docs/settings"))).toContain("share-the-settings-with-your-team");
  });

  it("send a link to another file to GitHub, and leave any other address as it is", () => {
    expect(linkOf("license.md")).toBe(`${REPO}/blob/main/docs/license.md`);
    expect(linkOf("../apps/cli/README.md#releasing")).toBe(`${REPO}/blob/main/apps/cli/README.md#releasing`);
    expect(linkOf("merge.md#take-a-merge-back")).toBe("/docs/merge#take-a-merge-back");
    expect(linkOf("https://example.com")).toBe("https://example.com");
    expect(linkOf("./merge.md")).toBe("/docs/merge");
    expect(linkOf("#here")).toBe("#here");
    expect(linkOf(`${SITE}/blog`)).toBe("/blog");
    expect(linkOf(`${SITE}/install.sh`)).toBe(`${SITE}/install.sh`);
  });

  it("have tables that name the column of each cell, and a heading in every row", async () => {
    const html = await htmlOf("/docs/json-output");

    expect(html).toContain(
      '<tr><th scope="row"><span><code><span class="whole">USAGE</span></code></span></th><td data-name="What it means">'
    );

    expect(html).toMatch(/<tr class="group"><th scope="row"><span><strong>Your Postgres/);
  });

  it("have curly quotes in the text and straight ones in commands", async () => {
    const text = textOf(await htmlOf("/docs/find-branches"));

    expect(text).toContain("When you haven’t".toLowerCase());
    expect(text).toContain("branchkit describe &quot;Add a sale price&quot;");
  });

  it.each(ALL_PAGES)("are there in Markdown at $path.md, with links that work from anywhere", async (page) => {
    const { path } = page;
    const { docsMarkdown } = await import("./docs/markdown");
    const answer = await docsMarkdown(path);

    expect(answer.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    const markdown = await answer.text();
    const [heading] = source(fileOf(page)).split("\n");

    expect(markdown.startsWith(`${heading}\n\nFrom ${SITE}${path}\n\n`)).toBe(true);
    expect([...markdown.matchAll(/\]\(([^)]*)\)/g)].map(([, href]) => href).filter((href) => !href.startsWith("https://"))).toEqual([]);
    expect(markdown).not.toContain(".md.md");
  });

  it("give a link its place in Markdown only where there is one", () => {
    const inMarkdown = (link: string) => markdownOf(PAGES.merge, `# Merge\n\n[It](${link})`).split("[It]")[1];

    expect(inMarkdown(`${SITE}/`)).toBe(`(${SITE}/)`);
    expect(inMarkdown("README.md")).toBe(`(${SITE}/docs.md)`);
    expect(inMarkdown("merge.md#look")).toBe(`(${SITE}/docs/merge.md#look)`);
    expect(inMarkdown(`${SITE}/blog`)).toBe(`(${SITE}/blog.md)`);
    expect(inMarkdown('images/merge.svg "Two sides"')).toBe(`(${SITE}/docs/images/merge.svg "Two sides")`);
    // Links with their address somewhere else in the file would stay as they are.
    expect(files.filter((file) => /^\[[^\]]+\]: /m.test(source(file)))).toEqual([]);
  });

  it("have quotes that open and close, also around code", () => {
    expect(curly(`"It's" ("new")`)).toBe("“It’s” (“new”)");
    expect(curly('" now', "new")).toBe("” now");
  });

  it("answer for their own addresses only, with one route for all pages", async () => {
    const { getRouter } = await import("./router");

    const routes = getRouter().routesByPath as unknown as Record<
      string,
      { options: { server: { handlers: { GET: (_: object) => Promise<Response> } } } }
    >;

    const ask = (route: string, page?: string) => routes[route].options.server.handlers.GET({ params: { page } });

    expect(await (await ask("/docs.md")).text()).toMatch(/^# Get started/);
    expect(await (await ask("/docs/{$page}.md", "merge")).text()).toMatch(/^# Merge/);
    expect((await ask("/docs/{$page}.md", "nowhere")).status).toBe(404);
  });

  it("draw the pictures in the page, for a desktop and for a phone, and say in words what is in them", async () => {
    const used = new Set<string>();

    for (const page of ALL_PAGES) {
      const html = await htmlOf(page.path);
      const pictures = [...source(fileOf(page)).matchAll(/^!\[(.*?)\]\(images\/(.*?)\.svg "(.*?)"\)$/gm)];

      // One that is written in another way would not be found here.
      expect(source(fileOf(page)).split("![").length - 1, page.path).toBe(pictures.length);
      expect(html).not.toContain('<img src="images');

      for (const [, alt, name, caption] of pictures) {
        used.add(`${name}.svg`).add(`${name}-phone.svg`);
        expect(html).toContain(`<div role="img" aria-label="${curly(alt)}">`);
        expect(html).toContain(`<figcaption>${curly(caption)}</figcaption>`);
        expect(html).toContain(readFileSync(`${folder}/images/${name}.svg`, "utf-8").trim());
        expect(html).toContain(readFileSync(`${folder}/images/${name}-phone.svg`, "utf-8").trim());
      }
    }

    expect([...used].toSorted()).toEqual(readdirSync(`${folder}/images`).toSorted());
  });

  it.each(readdirSync(`${folder}/images`))("have a picture in %s that can be read, on GitHub too", (file) => {
    const picture = readFileSync(`${folder}/images/${file}`, "utf-8");

    // An id or a style would also count for the rest of the page.
    expect(picture).not.toMatch(/<style| (?:id|class|style)="/);
    expect(picture).toContain(`viewBox="0 0 ${file.endsWith("-phone.svg") ? 350 : 600} `);
    expect(Math.min(...[...picture.matchAll(/font-size="(.*?)"/g)].map(([, size]) => Number(size)))).toBeGreaterThanOrEqual(12);
  });

  it.each(files)("show the JSON in %s with one field per line", (file) => {
    for (const [, code] of source(file).matchAll(/^```json\n(.*?)\n```$/gms)) {
      expect(code).toBe(JSON.stringify(JSON.parse(code), null, 2));
    }
  });

  it("say how to install it as the rest of the website does", () => {
    for (const file of ["README.md", "install.md"]) {
      expect(source(file)).toContain(INSTALL);
    }

    for (const file of ["README.md", "install.md", "ai-agents.md"]) {
      expect(source(file).replaceAll(/\s+/g, " "), file).toContain(PROMPT.replaceAll(/\s+/g, " "));
    }
  });
});

describe("the feed", () => {
  it("has every article, newest first, for feed readers", async () => {
    const feed = await fileAt("/feed.xml", "application/rss+xml; charset=utf-8");
    const items = [...feed.matchAll(/<item>(.*?)<\/item>/gs)].map(([, item]) => item);
    const tags = ["title", "link", "guid", "description", "category", "dc:creator", "pubDate"];

    expect(feed).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<rss version="2\.0"/);
    expect(feed).toContain(`<atom:link href="${SITE}/feed.xml" rel="self" type="application/rss+xml"/>`);

    expect(items.map((item) => tags.map((tag) => item.match(new RegExp(`<${tag}>(.*?)</${tag}>`))?.[1]))).toEqual(
      ALL.map(({ slug, title, description, subject, published }) => {
        const url = `${SITE}/blog/${slug}`;

        return [title, url, url, description, subject, author.name, new Date(published).toUTCString()];
      })
    );
  });

  it("stays valid with characters that mean something in XML", async () => {
    const { feedOf } = await import("./blog/feed");

    const text = "A <b> & a > c";
    const feed = feedOf([{ ...ARTICLES.worktrees, title: text, description: text }]);

    expect(feed).toContain("<title>A &lt;b&gt; &amp; a &gt; c</title>");
    expect(feed).toContain("<description>A &lt;b&gt; &amp; a &gt; c</description>");
  });

  it("is linked from the head of every page", async () => {
    for (const path of ["/", "/docs", "/docs/merge", "/blog", "/blog/author", ...ALL.map(({ slug }) => `/blog/${slug}`)]) {
      expect(await render(path)).toContain('<link rel="alternate" type="application/rss+xml" title="Branchkit blog" href="/feed.xml"/>');
    }
  });
});

describe("a page in markdown", () => {
  const markdownAt = (path: string): Promise<string> => fileAt(path, "text/markdown; charset=utf-8");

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
    const markdown = await markdownAt(path);

    for (const { slug, title, summary } of ALL) {
      expect(markdown).toContain(`## [${title}](${SITE}/blog/${slug}.md)`);
      expect(markdown).toContain(summary);
    }
  });

  it("says who the author is, and links to that from an article", async () => {
    const markdown = await markdownAt("/blog/author.md");

    expect(markdown).toMatch(/^# Jordy van den Aardweg\n\nCreator of Branchkit · \[GitHub\]\(.*?\) · \[LinkedIn\]\(.*?\)\n/);
    const [, story] = (await render("/blog/author")).match(/<p class="tale">(.*?)<\/p>/) ?? [];

    expect(story.length).toBeGreaterThan(100);
    expect(unmarked(markdown)).toContain(wordsOf(story));
    expect(await markdownAt(`/blog/${ALL[0].slug}.md`)).toContain(`By [Jordy van den Aardweg](${SITE}/blog/author.md), creator`);
  });

  it("has all the text of the page about Branchkit", async () => {
    const markdown = await markdownAt("/about.md");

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
    const links = [...main.matchAll(/ href="(.*?)"/g)].map(([, href]) => new URL(href, SITE).href);

    expect(links).toHaveLength(5);
    expect(links).toContain(`${SITE}/docs/how-it-works#known-limits`);
    expect(await render("/docs/how-it-works")).toContain(' id="known-limits"');
    // The author's page is there in markdown too, and the markdown links to that.
    expect(links.filter((href) => !markdown.includes(`](${href})`))).toEqual([`${SITE}/blog/author`]);
    expect(markdown).not.toMatch(/<[A-Z/]|undefined|add-sale/);
  });

  it.each(ALL)("has all the text of the article $slug", async ({ slug, title, description }) => {
    const markdown = await markdownAt(`/blog/${slug}.md`);

    expect(markdown.split("\n").slice(0, 4)).toEqual([`# ${title}`, "", description, ""]);
    const html = await render(`/blog/${slug}`);
    const [, prose] = html.match(/<div class="cell text prose[^"]*">(.*)<section class="written-by/s) ?? [];
    const text = unmarked(markdown);

    // An item of a list can have commands in it, which are a part of their own.
    const parts = ["h2", "h3", "p", "th", "td", "pre", "li"]
      .flatMap((tag) => [...prose.matchAll(new RegExp(`<${tag}\\b[^>]*>(.*?)</${tag}>`, "gs"))])
      .map((found) => found[1])
      .filter((part) => !/<(?:p|pre)\b/.test(part))
      .map(wordsOf);

    expect(parts.length).toBeGreaterThan(50);
    expect(markdown).toContain(`## Written by ${AUTHOR.name}\n\n${AUTHOR.story}\n`);
    expect(html).toContain(`<p>${AUTHOR.story}</p>`);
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
    const markdown = await markdownAt(`/blog/${slug}.md`);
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

  const site = { "/": "the page", "/index.md": "the markdown", "/docs/merge": "the docs", "/docs/merge.md": "the docs in markdown" };

  const ask = async (path: string, accept?: string, files: Record<string, string> = site): Promise<string> => {
    start.fetch.mockResolvedValue(new Response("rendered"));
    const request = new Request(`${SITE}${path}`, { headers: accept ? { accept } : {} });

    return (await worker.fetch(request, assets(files))).text();
  };

  it("answers a page in HTML, and in markdown for who asks for that", async () => {
    expect(await ask("/")).toBe("the page");
    expect(await ask("/", "text/html,application/xhtml+xml,*/*;q=0.8")).toBe("the page");
    // As Claude Code asks.
    expect(await ask("/", "text/markdown, text/html, */*")).toBe("the markdown");
    expect(await ask("/?ref=x", "text/markdown")).toBe("the markdown");
    expect(await ask("/docs/merge", "text/html")).toBe("the docs");
    expect(await ask("/docs/merge?ref=x", "text/markdown, text/html, */*")).toBe("the docs in markdown");
    expect(start.fetch).not.toHaveBeenCalled();
  });

  it("answers in HTML when there is no markdown", async () => {
    expect(await ask("/docs/merge", "text/markdown", { "/docs/merge": "the docs" })).toBe("the docs");
  });

  it("renders a page while the build has no file for it yet, and any other path", async () => {
    expect(await ask("/", undefined, {})).toBe("rendered");
    expect(await ask("/docs/merge", undefined, {})).toBe("rendered");
    expect(await ask("/nowhere", "text/markdown")).toBe("rendered");
  });

  it.each([404, 406])("tells who asks for markdown that there is no such page, when rendering it gives a %i", async (status) => {
    start.fetch.mockResolvedValue(new Response("rendered", { status }));
    const answer = (accept: string) => worker.fetch(new Request(`${SITE}/nowhere`, { headers: { accept } }), assets(site));

    const markdown = await answer("text/markdown, text/html, */*");

    expect(markdown.status).toBe(404);
    expect(markdown.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(await markdown.text()).toContain(`${SITE}/llms.txt`);
    expect(await (await answer("text/html")).text()).toBe("rendered");
  });

  it("runs for every page, and caches are told that its answer depends on what the request asks for", async () => {
    const { runWorkerFirst } = config.worker.assets;
    const matches = (pattern: string, path: string) => new RegExp(`^${pattern.replaceAll("*", ".*")}$`).test(path);

    const varying = [...readFileSync("public/_headers", "utf-8").matchAll(/^(\/.*)\n {2}Vary: Accept$/gm)].map(([, path]) => path);

    const pages = [...(await fileAt("/sitemap.xml", "application/xml")).matchAll(/<loc>(.*?)<\/loc>/g)].map(
      ([, url]) => new URL(url).pathname
    );

    expect(pages).toContain("/docs/merge");

    for (const path of pages) {
      for (const patterns of [runWorkerFirst, varying]) {
        expect(
          patterns.filter((pattern) => matches(pattern, path)),
          path
        ).not.toEqual([]);
      }
    }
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
