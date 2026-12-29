/** Turns the Markdown files in /docs into pages: headings with the same ids as on GitHub, links between the pages, and tables that fit a phone. */
import mdx from "@mdx-js/rollup";
import rehypeShiki from "@shikijs/rehype";
import type { RehypeShikiOptions } from "@shikijs/rehype";
import GithubSlugger from "github-slugger";
import remarkGfm from "remark-gfm";
import type { Plugin } from "vite";

import { highlight } from "./src/blog/highlight.ts";
import { curly, linkOf } from "./src/docs/pages.ts";

/** What a file is made of, before it is a page. */
interface Node {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, string>;
  children?: Node[];
}

const plain = ({ value, children = [] }: Node): string => value ?? children.map(plain).join("");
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

/** Changes the page in place, and gives its heading and its contents. */
function forWebsite(tree: Node) {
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
        contents.push({ id, name: curly(plain(node)), inside: isTag(node, "h3") || undefined });
      }
    }

    if (isTag(node, "a") && node.properties) {
      node.properties.href = linkOf(node.properties.href);
    }

    if (isTag(node, "table")) {
      table(node);
    }

    node.children?.forEach(visit);
  };

  visit(tree);

  return { heading: curly(plain(heading)), contents };
}

/** What a terminal prints is too wide for some screens. Safari only scrolls it with the keyboard when it can have the focus. */
const scrolls: NonNullable<RehypeShikiOptions["transformers"]>[number] = {
  pre(node) {
    if (this.options.lang === "text") {
      node.properties.tabIndex = 0;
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
          void found.set(path, forWebsite(tree as Node)),
      [
        rehypeShiki,
        {
          ...highlight,
          transformers: [...(highlight.transformers ?? []), scrolls],
          langs: ["sh", "json", "sql", "toml"],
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
  };
}
