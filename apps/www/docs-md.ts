/** Turns the Markdown files in /docs into pages: pictures inside the page, headings with the same ids as on GitHub, links between the pages, and tables that fit a phone. */
import { globSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import mdx from "@mdx-js/rollup";
import rehypeShiki from "@shikijs/rehype";
import type { RehypeShikiOptions } from "@shikijs/rehype";
import GithubSlugger from "github-slugger";
import remarkGfm from "remark-gfm";
import type { Plugin } from "vite";

import { highlight } from "./src/blog/highlight.ts";
import { curly, linkOf } from "./src/docs/pages.ts";

const DOCS = join(import.meta.dirname, "../../docs");

/** What a file is made of, before it is a page. */
interface Node {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, string>;
  children?: Node[];
}

const plain = ({ value, children = [] }: Node): string => value ?? children.map(plain).join("");

/** The text of a heading for the list of contents. Code in it stays code there: it is between backticks, as in the file. */
const nameOf = (node: Node): string =>
  node.tagName === "code" ? `\`${plain(node)}\`` : (node.value ?? (node.children ?? []).map(nameOf).join(""));

const isTag = (node: Node, ...names: string[]) => names.includes(node.tagName ?? "");
const inside = ({ children = [] }: Node, ...names: string[]) => children.filter((node) => isTag(node, ...names));

/** The first cell of a row says what the row is about. On a phone, every other cell needs the name of its column. */
function table(node: Node) {
  const [names] = inside(node, "thead")
    .flatMap((head) => inside(head, "tr"))
    .map((row) => inside(row, "th").map(plain));

  for (const row of inside(node, "tbody").flatMap((body) => inside(body, "tr"))) {
    const cells = inside(row, "td");

    for (const [i, cell] of cells.entries()) {
      cell.properties = i === 0 ? { scope: "row" } : { "data-name": names[i] };
      cell.tagName = i === 0 ? "th" : "td";
      cell.children = [{ type: "element", tagName: "span", properties: {}, children: cell.children }];
    }

    // A row with only a first cell is a heading for the ones below it.
    if (cells.length > 1 && cells.slice(1).every((cell) => plain(cell) === "")) {
      row.properties = { className: "group" };
    }
  }
}

/**
 * A picture goes into the page as a drawing and not as an image, which could not use the font of the page. It takes the place of its
 * paragraph. The one for a phone is beside it, and the page shows the one that fits.
 */
function drawing(paragraph: Node, folder: string) {
  const [{ properties: { src, alt, title } = {} }] = inside(paragraph, "img");
  const drawn = (file: string) => readFileSync(join(folder, file), "utf-8");

  paragraph.tagName = "figure";
  paragraph.children = [];
  paragraph.properties = { alt: curly(alt), title: curly(title), wide: drawn(src), narrow: drawn(src.replace(".svg", "-phone.svg")) };
}

/** Changes the page in place, and gives its heading and its contents. `folder` is where its file is. */
function forWebsite(tree: Node, folder: string) {
  const slugger = new GithubSlugger();
  const contents: { id: string; name: string; inside?: true }[] = [];
  const [heading] = inside(tree, "h1");

  // The page has a place of its own for the heading.
  tree.children = tree.children?.filter((node) => node !== heading);

  // GitHub counts it too, when another heading has the same words.
  slugger.slug(plain(heading));
  /** The text right before a node, which says whether a quote there opens or closes. */
  let before = "";

  const visit = (node: Node) => {
    if (node.type === "raw") {
      throw new Error(`HTML in a file of docs/ is not on the website: ${node.value}`);
    }

    if (isTag(node, "code", "pre")) {
      before = plain(node);

      return;
    }

    if (node.type === "text") {
      const text = plain(node);

      node.value = curly(text, before);
      before = text;
    }

    if (isTag(node, "h2", "h3", "h4", "h5", "h6")) {
      const id = slugger.slug(plain(node));

      node.properties = { id };

      if (isTag(node, "h2", "h3")) {
        contents.push({ id, name: curly(nameOf(node)), inside: isTag(node, "h3") || undefined });
      }
    }

    if (isTag(node, "a") && node.properties) {
      node.properties.href = linkOf(node.properties.href);
    }

    if (isTag(node, "table")) {
      table(node);
    }

    if (inside(node, "img").length > 0) {
      drawing(node, folder);
    }

    node.children?.forEach(visit);
  };

  visit(tree);

  return { heading: curly(plain(heading)), contents };
}

/** Text with a wide space in it, or the line of a tree. */
const HAS_COLUMNS = /\S {2,}\S|^[├└│●]/;

/** What a terminal prints in columns stays that way, also where that is too wide for the screen. A sentence goes on below itself. */
const columns: NonNullable<RehypeShikiOptions["transformers"]>[number] = {
  line(node) {
    if (this.options.lang !== "text") {
      return;
    }

    const text = plain(node as Node);

    if (HAS_COLUMNS.test(text)) {
      this.addClassToHast(node, "columns");
    } else if (text.startsWith(" ")) {
      node.properties.style = `--starts: ${text.search(/\S/)}ch`;
    }
  },
};

export function docs(): Plugin {
  const found = new Map<string, ReturnType<typeof forWebsite>>();

  const pages = mdx({
    format: "md",
    remarkPlugins: [remarkGfm],
    rehypePlugins: [
      () =>
        (tree: object, { path }: { path: string }) =>
          void found.set(path, forWebsite(tree as Node, dirname(path))),
      [
        rehypeShiki,
        {
          ...highlight,
          transformers: [...(highlight.transformers ?? []), columns],
          langs: ["sh", "json", "sql", "toml", "markdown"],
          fallbackLanguage: "text",
        },
      ],
    ],
  });

  return {
    name: "docs",
    enforce: "pre",
    // Not a file that is asked for as plain text, with ?raw.
    async transform(source, id) {
      if (!/\/docs\/[^/]+\.md$/.test(id)) {
        return;
      }

      const page = await pages.transform(source, id);
      const facts = Object.entries(found.get(id) ?? {}).map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};`);

      return [page?.code, ...facts].join("\n");
    },
    /** The Markdown version of a page has the address of the picture itself. */
    generateBundle() {
      if (this.environment.name === "client") {
        for (const file of globSync("images/*.svg", { cwd: DOCS })) {
          this.emitFile({ type: "asset", fileName: `docs/${file}`, source: readFileSync(join(DOCS, file)) });
        }
      }
    },
  };
}
