/** Makes the blocks of code look like a terminal, while the site is built: the colors of what it prints, and a command with its answer in one window. */
import type { RehypeShikiOptions } from "@shikijs/rehype";

type Transformer = NonNullable<RehypeShikiOptions["transformers"]>[number];

/** What a page is made of, before React draws it. */
export interface Node {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, string>;
  children?: Node[];
}

export const plain = ({ value, children = [] }: Node): string => value ?? children.map(plain).join("");

/** The ones in home.css: leaf, amber, coral and quiet. */
const COLORS: Record<string, string> = { good: "#2fbf7d", changed: "#dba63f", bad: "#ef6a5a", quiet: "#9c9b94", label: "#9c9b94" };

/** The start of a line that says what Branchkit did. The lines below it, which start to the right, are details. */
const DID = /^(?:created|merged|promoted|saved|restored|protected|Successfully removed)\b/;

/** What has a color in the output of any command, found by how it is written. The rest is as bright as a command. */
const PARTS = new RegExp(
  [
    // A question that waits for an answer, what was done, and what is right or new.
    `(?<good>${[
      String.raw`^[?❯](?= )`,
      DID.source,
      // Only the mark, where a sentence about a program comes after it.
      String.raw`✓(?= \S+ \(pid)`,
      String.raw`✓(?: [^\s,]+)+`,
      "← here",
      String.raw`\b[\d,]+ new(?: table)?\b(?! row| version)`,
    ].join("|")})`,
    `(?<changed>${[String.raw`^(?:warning|note):`, String.raw`^\d+ conflicts?\.`, String.raw`\b[\d,]+ changed\b(?! row)`, "(?<=  )changed(?=  )"].join("|")})`,
    `(?<bad>${[String.raw`^error:`, String.raw`[✗▲▼](?= \S+ \(pid)`, String.raw`[✗▲▼](?: [^\s,]+)+`, String.raw`\b[\d,]+ only in base\b`].join("|")})`,
    `(?<quiet>${[
      // The names of the columns, and a remark.
      String.raw`^\s*[A-Z]+(?: +[A-Z]+)*$`,
      String.raw`^\s*(?:Not (?:listed|compared):|One (?:row|table):|For a whole table|With --plan|The other \d|found in:).*`,
      // A tree: its lines, and what is about a database, up to a mark.
      "^[│├└─ ]+(?=[●○◆])|[○◆]",
      String.raw`(?<=^[│├└─ ]*[●○◆] \S+)(?= )[^✓✗▲▼←]+`,
      String.raw`\[[yY]/[nN]\]`,
      String.raw`\b\d+(?:\.\d+)? (?:B|kB|MB|GB)\b`,
    ].join("|")})`,
    // The name of a row.
    String.raw`(?<label>(?<=^ {2})(?:[A-Z][\w -]*?|pg tools)(?= {2}))`,
  ].join("|"),
  "g"
);

/** The parts of a line, one after the other, with their color. The answers to pick from look like rows with a name, but have no color. */
function partsOf(line: string, answers: boolean) {
  const parts: { text: string; color?: string }[] = [];
  let end = 0;

  for (const { 0: text, index, groups = {} } of line.matchAll(PARTS)) {
    const kind = Object.keys(groups).find((name) => groups[name] !== undefined) as string;

    parts.push({ text: line.slice(end, index) }, { text, color: answers && kind === "label" ? undefined : COLORS[kind] });
    end = index + text.length;
  }

  return [...parts, { text: line.slice(end) }].filter(({ text }) => text !== "");
}

/** Text with a wide space in it, or the line of a tree. */
const HAS_COLUMNS = /\S {2,}\S|^[├└│●]/;

/**
 * Colors a `text` block, which is what a terminal prints. The block itself has no codes for colors, because GitHub would show those. What a
 * terminal prints in columns stays that way, also where that is too wide for the screen. A sentence goes on below itself.
 */
export const output: Transformer = {
  tokens(lines) {
    // The fields of an answer in JSON have no parts.
    if (this.options.lang !== "text" || this.source.startsWith("{")) {
      return;
    }

    const answers = this.source.includes("\n❯ ");
    let details = false;
    let offset = 0;

    return lines.map((tokens) => {
      const line = tokens.map(({ content }) => content).join("");

      const isDetail = details && line.startsWith("  ");
      const parts = isDetail ? [{ text: line, color: COLORS.quiet }] : partsOf(line, answers);

      details = isDetail || DID.test(line);

      const colored = parts.map(({ text, color }) => {
        const token = { content: text, offset, color };

        offset += text.length;

        return token;
      });

      // The end of the line.
      offset++;

      return colored;
    });
  },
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

const isBlock = ({ tagName, properties = {} }: Node, ...langs: string[]) => tagName === "pre" && langs.includes(properties["data-lang"]);

/** Every command of a block in a part of its own, which gets a button to copy it. A command on several lines is one part with all of the block. */
function splitCommands(pre: Node) {
  const [code] = pre.children as Node[];
  const pieces = code.children as Node[];
  const lines = pieces.filter(({ type }) => type === "element");
  const each = lines.every((line) => !/^\s|\\$/.test(plain(line)));
  const commands = each ? lines.map((line, i) => (i < lines.length - 1 ? [line, { type: "text", value: "\n" }] : [line])) : [pieces];

  code.children = commands.map((children) => ({ type: "element", tagName: "kbd", properties: {}, children }));
}

/** Joins a block of commands with what the terminal prints, where that comes right after it. */
export const sessions = () =>
  function join({ children = [] }: Node): void {
    // The empty lines between the blocks are text.
    const nodes = children.filter(({ type, value }) => type !== "text" || value?.trim());

    for (const [i, node] of nodes.entries()) {
      const next: Node | undefined = nodes[i + 1];

      if (next && isBlock(node, "sh", "bash") && isBlock(next, "text", "ansi")) {
        node.properties = { ...node.properties, "data-part": "commands" };
        next.properties = { ...next.properties, "data-part": "answer" };
        splitCommands(node);
      }

      join(node);
    }
  };
