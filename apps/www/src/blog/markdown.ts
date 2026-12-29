/** The pages under /blog in plain markdown, from the same .mdx files and articles.ts as the pages themselves. The page about Branchkit uses it too. */
import { INSTALLS, SITE, WAYS_TO_INSTALL } from "../home/commands";
import { ALL, articlePath, AUTHOR, AUTHOR_PATH, BLOG, BLOG_NAME, dayOf, inOrder, markdownPath, nextAfter, wasUpdated } from "./articles";
import type { Article } from "./articles";

/** What the text of an article is made of, before React draws it. */
type Content = string | undefined | Element | Content[];
interface Element {
  type: string | symbol;
  // oxlint-disable-next-line typescript/no-explicit-any -- each element has props of its own
  props: { children?: Content } & Record<string, any>;
}

/** Here each of these is only its name, where the page gets a component. */
const COMPONENTS = Object.fromEntries(
  ["H2", "H3", "Figure", "Install", "Table", "Ways", "Opening", "Floor", "Rest"].map((name) => [name, name])
);

const all = (content: Content): Exclude<Content, Content[]>[] => (Array.isArray(content) ? content.flatMap(all) : [content]);
const elements = (content: Content) => all(content).filter((part) => typeof part === "object");

/** The text as it is written, for code. */
const plain = (content: Content): string =>
  all(content)
    .map((part) => (typeof part === "object" ? plain(part.props.children) : part))
    .join("");

/** Text on one line. `url` is the address of the page, because a link to a part of it has to work from anywhere. */
const inline = (content: Content, url: string): string =>
  all(content)
    .map((part) => {
      if (typeof part !== "object") {
        return part?.replaceAll(/[\\`*_<[\]]/g, String.raw`\$&`).replaceAll(/\s+/g, " ");
      }

      const { type, props } = part;

      switch (type) {
        case "code": {
          return `\`${plain(props.children)}\``;
        }
        case "a": {
          return `[${inline(props.children, url)}](${new URL(props.href, url)})`;
        }
        default: {
          return inline(props.children, url);
        }
      }
    })
    .join("");

function table({ caption, firstColumn = caption, head, rows }: Element["props"], url: string) {
  const row = (cells: Content[]) => `| ${cells.map((cell) => inline(cell, url).replaceAll("|", String.raw`\|`)).join(" | ")} |`;
  const titles = [firstColumn, ...head];

  return [row(titles), row(titles.map(() => "---")), ...rows.map(row)].join("\n");
}

/** An item can have commands in it. Then all of them have an empty line in between. */
function list({ type, props }: Element, url: string) {
  const items = elements(props.children).map(({ props: { children } }) => {
    const inside = blocks(children, url);

    return inside.length > 0 ? inside : [inline(children, url)];
  });

  const gap = items.some(({ length }) => length > 1) ? "\n\n" : "\n";

  return items
    .map((parts, i) => {
      const mark = type === "ol" ? `${i + 1}. ` : "- ";

      return mark + parts.join("\n\n").replaceAll(/\n(?=[^\n])/g, `\n${" ".repeat(mark.length)}`);
    })
    .join(gap);
}

/** Everything in `content` that stands on its own, one by one. */
function blocks(content: Content, url: string): string[] {
  return elements(content).flatMap((element) => {
    const { type, props } = element;
    const text = () => inline(props.children, url);

    switch (type) {
      case "H2": {
        return `## ${text()}`;
      }
      case "H3": {
        return `### ${text()}`;
      }
      case "p": {
        return text();
      }
      case "ul":
      case "ol": {
        return list(element, url);
      }
      case "pre": {
        return `\`\`\`${props["data-lang"] === "sh" ? "sh" : ""}\n${plain(props.children).trimEnd()}\n\`\`\``;
      }
      case "Table": {
        return table(props, url);
      }
      case "Figure": {
        // Someone who can't see the picture has its explanation.
        return [`**Picture: ${inline(props.title, url)}**`, ...blocks(props.children, url)];
      }
      case "Install": {
        return WAYS_TO_INSTALL.flatMap((kind) => [
          `${INSTALLS[kind].name}:`,
          `\`\`\`${kind === "install" ? "sh" : ""}\n${INSTALLS[kind].text}\n\`\`\``,
        ]);
      }
      case "Ways": {
        const { byHand, branchkit } = props;

        return [byHand, { ...branchkit, to: "#branchkit" }]
          .map((way) => `- [${inline(way.title, url)}](${new URL(way.to, url)}): ${inline(way.text, url)}`)
          .join("\n");
      }
      default: {
        // A fragment, and what is around a part of the text. Text in the middle of a line is not for here, and neither is a drawing.
        return typeof type === "symbol" || type === "Opening" || type === "Rest" ? blocks(props.children, url) : [];
      }
    }
  });
}

/** The text of an .mdx file for the page at `url`, one part at a time. Not drawn by React: only what it would draw. The names in COMPONENTS are not components, so their type is wrong. */
export const partsOf = (text: typeof import("*.mdx"), url: string) =>
  blocks((text.default as unknown as (props: object) => Content)({ components: COMPONENTS }), url);

export const join = (parts: string[]) => `${parts.join("\n\n")}\n`;

/** The address of the markdown of an article. */
const addressOf = ({ slug }: Article) => SITE + markdownPath(articlePath(slug));
const STORY = AUTHOR.story.join(`[${AUTHOR.company.name}](${AUTHOR.company.url})`);

/** What the card of an article says. */
const card = (article: Article) =>
  [`## [${article.title}](${addressOf(article)})`, `${article.subject}, ${dayOf(article.published)}`, article.summary].join("\n\n");

export function articleMarkdown(article: Article, text: typeof import("*.mdx")) {
  const { slug, title, description, published, updated } = article;
  const url = SITE + articlePath(slug);
  const changed = wasUpdated(article) ? ` · Updated on ${dayOf(updated)}` : "";

  return join([
    `# ${title}`,
    description,
    `By [${AUTHOR.name}](${SITE}${markdownPath(AUTHOR_PATH)}), creator of Branchkit · Published on ${dayOf(published)}${changed}`,
    `From ${url}`,
    ...partsOf(text, url),
    `## Written by ${AUTHOR.name}`,
    STORY,
    "## Read next",
    [
      ...nextAfter(article, ALL).map((other) => `- [${other.title}](${addressOf(other)}): ${other.summary}`),
      `- [All articles](${SITE}${markdownPath("/blog")})`,
    ].join("\n"),
  ]);
}

export const blogMarkdown = () => join([`# ${BLOG_NAME}`, BLOG.description, ...inOrder(ALL).map(card)]);

export const authorMarkdown = () =>
  join([
    `# ${AUTHOR.name}`,
    `${AUTHOR.role} · [GitHub](${AUTHOR.url}) · [LinkedIn](${AUTHOR.linkedin})`,
    `From ${SITE}${AUTHOR_PATH}`,
    STORY,
    ...ALL.map(card),
  ]);

/** On the live site these are files, with their headers in public/_headers. */
export const asMarkdown = (text: string) => new Response(text, { headers: { "content-type": "text/markdown; charset=utf-8" } });
