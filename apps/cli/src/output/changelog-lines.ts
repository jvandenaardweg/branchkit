/** What changed per version, as text. */
import type { VersionChanges } from "../changelog";
import { plural, wrap } from "./text";
import { type Paint, painter } from "./text-width";

/** What is under the changelog's own headings: how one is counted, and the heading a person gets to see. */
const KINDS: Record<string, { label: string; noun: "fix" | "new feature" | "speed-up"; style: "bold" | ["bold", "green"] } | undefined> = {
  "Bug Fixes": { label: "Fixed", noun: "fix", style: "bold" },
  Features: { label: "New", noun: "new feature", style: ["bold", "green"] },
  "Performance Improvements": { label: "Faster", noun: "speed-up", style: "bold" },
};

/** As plain lines, one per change: for a script, a file or an agent. What breaks in any of them goes first. */
export function changeLines(versions: VersionChanges[]): string[] {
  const list = (heading: string, items: string[]): string[] => [`${heading}:`, ...items.map((item) => `- ${item}`)];
  const breaking = versions.flatMap((version) => version.breaking);

  const blocks = versions.map(({ date, sections, version }) => [
    date === null ? version : `${version} (${date})`,
    ...Object.entries(sections).flatMap(([heading, items]) => list(heading, items)),
  ]);

  return (breaking.length === 0 ? blocks : [list("Breaking changes", breaking), ...blocks]).flatMap((block, index) =>
    index === 0 ? block : ["", ...block]
  );
}

/** The widest that a line of text gets, however wide the terminal is: longer ones are hard to read. */
const WIDEST = 100;

/** `items` as a list in `width` columns, with what is between backticks in colour. */
function bullets(items: string[], paint: Paint, width: number): string[] {
  return items.flatMap((item) => {
    // Word by word: a colour that goes on after a fold would also colour what is drawn next to it.
    const coloured = item.replaceAll(/`[^`]+`/g, (code) => code.replaceAll(/\S+/g, (word) => paint("cyan", word)));

    return wrap(coloured, Math.min(width, WIDEST) - 4).map((line, index) => `${index === 0 ? "  - " : "    "}${line}`);
  });
}

const spaced = (blocks: string[][]): string[] => blocks.flatMap((block, index) => (index === 0 ? block : ["", ...block]));

const breakingBlocks = (versions: VersionChanges[], paint: Paint, width: number): string[][] =>
  versions
    .filter(({ breaking }) => breaking.length > 0)
    .map(({ breaking, version }) => [paint(["bold", "yellow"], `! Breaking in ${version}`), ...bullets(breaking, paint, width)]);

/** What no longer works as it did, by the version that changed it, for a person at a terminal of `width` columns. */
export const breakingLayout = (versions: VersionChanges[], color: boolean, width: number): string[] =>
  spaced(breakingBlocks(versions, painter(color), width));

/**
 * Every version with a heading per kind of change, for a person at a terminal of `width` columns. Of several versions, what
 * breaks in any of them goes first.
 */
export function changeLayout(versions: VersionChanges[], color: boolean, width: number): string[] {
  const paint = painter(color);
  const isOne = versions.length === 1;

  const list = (heading: string, items: string[]): string[] => [
    `  ${heading} ${paint("dim", `(${items.length})`)}`,
    ...bullets(items, paint, width),
  ];

  const blocks = versions.map(({ breaking, date, sections, version }) => {
    const breaks = isOne
      ? list(paint(["bold", "yellow"], "! Breaking"), breaking)
      : [`  ${paint("yellow", `! ${plural(breaking.length, "breaking change")}`)}${paint("dim", ", listed at the top")}`];

    const kinds = Object.entries(sections).map(([heading, items]) => {
      const { label, style } = KINDS[heading] ?? { label: heading, style: "bold" };

      return list(paint(style, label), items);
    });

    return [
      paint("bold", version) + (date === null ? "" : `  ${paint("dim", date)}`),
      ...spaced([...(breaking.length === 0 ? [] : [breaks]), ...kinds]),
    ];
  });

  return spaced([...(isOne ? [] : breakingBlocks(versions, paint, width)), ...blocks]);
}

/** How much changed, e.g. "1 breaking change, 15 new features, 17 fixes"; empty for nothing. */
export function summaryOf(versions: VersionChanges[]): string {
  const counts = { "breaking change": 0, "new feature": 0, fix: 0, "speed-up": 0, "other change": 0 };

  for (const { breaking, sections } of versions) {
    counts["breaking change"] += breaking.length;

    for (const [heading, items] of Object.entries(sections)) {
      counts[KINDS[heading]?.noun ?? "other change"] += items.length;
    }
  }

  return Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([noun, count]) => plural(count, noun, noun === "fix" ? "fixes" : undefined))
    .join(", ");
}
