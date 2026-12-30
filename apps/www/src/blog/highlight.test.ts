/** How the build colors the code in the articles. */
import { readdirSync, readFileSync } from "node:fs";

import rehypeShiki from "@shikijs/rehype";
import { expect, it } from "vitest";

import { highlight } from "./highlight";

interface Piece {
  type: string;
  value?: string;
  tagName?: string;
  properties?: { style?: string; class?: string };
  children?: Piece[];
}

/** Every piece of text in a block of code, with its color and whether it has to stay on one line. */
async function pieces(lang: string, code: string): Promise<string[]> {
  const text = {
    type: "element",
    tagName: "code",
    properties: { className: [`language-${lang}`] },
    children: [{ type: "text", value: code }],
  };

  const tree: Piece = { type: "root", children: [{ type: "element", tagName: "pre", properties: {}, children: [text as Piece] }] };
  const color = rehypeShiki.call({} as never, highlight) as unknown as (tree: Piece) => Promise<void>;

  await color(tree);
  const found: string[] = [];

  const walk = ({ value, tagName, properties, children = [] }: Piece, look: string): void => {
    if (value?.trim()) {
      found.push(`${value.trim()}${look}`);
    }

    if (tagName === "wbr") {
      found.push("<wbr>");
    }

    const of = [properties?.style?.match(/#\w+/)?.[0], properties?.class].filter(Boolean).join(" ");

    for (const child of children) {
      walk(child, of ? ` (${of})` : "");
    }
  };

  walk(tree, "");

  return found;
}

it("colors a command and its options, and keeps every word on one line", async () => {
  expect(await pieces("sh", "branchkit new --from add-sale")).toEqual([
    "branchkit (#2FBF7D whole)",
    "new (whole)",
    "--from (#DBA63F whole)",
    "add-sale (whole)",
  ]);
});

it("lets an address break before its last part only", async () => {
  expect(await pieces("sh", "curl https://branchkit.dev/install.sh")).toEqual([
    "curl (#2FBF7D whole)",
    "https://branchkit.dev/",
    "<wbr>",
    "install.sh",
  ]);
});

it("shows the colors that a terminal prints", async () => {
  expect(await pieces("ansi", String.raw`\e[31merror:\e[0m column "price" does not exist`)).toEqual([
    "error: (#ef6a5a whole)",
    'column "price" does not exist',
  ]);
});

const parse = (code: string): unknown => {
  try {
    return JSON.parse(code);
  } catch {
    return undefined;
  }
};

const ARTICLES = readdirSync(import.meta.dirname).filter((file) => file.endsWith(".mdx"));

it.each(ARTICLES)("shows the JSON in %s with one field per line", (file) => {
  const source = readFileSync(`${import.meta.dirname}/${file}`, "utf8");

  const blocks = [...source.matchAll(/^( *)```\w+\n(.*?)^\1```/gms)].map(([, indent = "", code = ""]) =>
    code
      .replaceAll(new RegExp(`^${indent}`, "gm"), "")
      .replaceAll(/\\e\[\d+m/g, "")
      .trim()
  );

  expect(blocks.length).toBeGreaterThan(0);

  for (const code of blocks) {
    const json = parse(code);

    if (typeof json === "object") {
      // The formatter keeps a list with one text on its line.
      const pretty = JSON.stringify(json, null, 2).replaceAll(/\[\s+("[^"\n]*")\s+\]/g, "[$1]");

      expect(code).toBe(pretty);
    }
  }
});
