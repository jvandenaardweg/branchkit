/** How the build colors the code in the articles. */
import { readdirSync, readFileSync } from "node:fs";

import rehypeShiki from "@shikijs/rehype";
import { describe, expect, it } from "vitest";

import { highlight } from "./highlight";
import { plain, sessions } from "./terminal";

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

const [GOOD, CHANGED, BAD, QUIET] = ["#2fbf7d", "#dba63f", "#ef6a5a", "#9c9b94"];

/** The parts of an output that have a color, one after the other. */
const colored = async (code: string) =>
  (await pieces("text", code)).flatMap((piece) => {
    const [, text, color] = piece.match(/^(.*) \((#\w+)/) ?? [];

    return text ? [[text, color]] : [];
  });

it.each([
  [
    "created shop_dev_add_sale\n  a copy of shop_dev as of just now",
    [
      ["created", GOOD],
      ["a copy of shop_dev as of just now", QUIET],
    ],
  ],
  // Only the lines right below it are details.
  [
    "merged shop_dev_add_sale into shop_dev\n\n  TABLE     ROWS\n  products  1 new · 2 changed",
    [
      ["merged", GOOD],
      ["TABLE     ROWS", QUIET],
      ["1 new", GOOD],
      ["2 changed", CHANGED],
    ],
  ],
  [
    "? This DROPS 1 database. Continue? [y/N] y",
    [
      ["?", GOOD],
      ["[y/N]", QUIET],
    ],
  ],
  [
    "? Which one?\n\n  Its own database  a copy\n❯ Not now           shared",
    [
      ["?", GOOD],
      ["❯", GOOD],
    ],
  ],
  [
    "  Migrations  ✓ same migrations\n  App         ✗ node (pid 10600) uses shop_dev",
    [
      ["Migrations", QUIET],
      ["✓ same migrations", GOOD],
      ["App", QUIET],
      ["✗", BAD],
    ],
  ],
  [
    "├─ ● shop_dev_fix_tax  7.8 MB  fix-tax  ▲ 1 not on main",
    [
      ["├─", QUIET],
      ["7.8 MB  fix-tax", QUIET],
      ["▲ 1 not on main", BAD],
    ],
  ],
  [
    "error: nothing to undo\nwarning: 1 row stays\n1 conflict. Merge again",
    [
      ["error:", BAD],
      ["warning:", CHANGED],
      ["1 conflict.", CHANGED],
    ],
  ],
  ["  shop_dev  7.7 MB\n1 new row stays in shop_dev", [["7.7 MB", QUIET]]],
  ["{database, created,\n changed}", []],
])("finds the parts of %j by how they are written", async (code, parts) => {
  expect(await colored(code)).toEqual(parts);
});

describe("a block of commands", () => {
  const block = (lang: string, code: string) => ({
    type: "element",
    tagName: "pre",
    properties: { "data-lang": lang },
    children: [
      {
        type: "element",
        tagName: "code",
        children: code
          .split("\n")
          .flatMap((line, i) => [
            ...(i > 0 ? [{ type: "text", value: "\n" }] : []),
            { type: "element", tagName: "span", children: [{ type: "text", value: line }] },
          ]),
      },
    ],
  });

  const gap = { type: "text", value: "\n" };

  /** The commands in the window, or nothing when the two blocks stay apart. */
  function commands(...nodes: object[]) {
    const [first, ...rest] = nodes as Parameters<typeof plain>[0][];

    sessions()({ type: "root", children: [{ type: "element", tagName: "li", children: [first, gap, ...rest] }] });

    return first.properties?.["data-part"] && first.children?.[0].children?.map(plain);
  }

  it("is in one window with the answer right below it, with every command apart", () => {
    const answer = block("text", "created shop_dev_add_sale");

    expect(commands(block("bash", "git checkout -b add-sale\nbranchkit new"), answer)).toEqual([
      "git checkout -b add-sale\n",
      "branchkit new",
    ]);

    expect(answer.properties).toMatchObject({ "data-part": "answer" });
  });

  it.each(["for m in *; do\n  echo $m\ndone", "branchkit new \\\n--from add-sale"])(
    "keeps one command on several lines together: %j",
    (code) => {
      expect(commands(block("sh", code), block("ansi", "done"))).toEqual([code]);
    }
  );

  it("stays as it is without an answer right below it", () => {
    const text = { type: "element", tagName: "p", children: [{ type: "text", value: "It says:" }] };

    expect(commands(block("sh", "branchkit new"), text, block("text", "created"))).toBeUndefined();
    expect(commands(block("json", "{}"), block("text", "created"))).toBeUndefined();
  });
});
