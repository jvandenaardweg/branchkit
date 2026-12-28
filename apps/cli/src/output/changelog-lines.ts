/** What changed per version, as text. */
import type { VersionChanges } from "../changelog";
import { plural } from "./text";

/** As lines for a person. What breaks in any of them goes first: the interactive view cuts off what doesn't fit. */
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

/** What is under the changelog's own headings. */
const NOUNS: Record<string, "fix" | "new feature" | "speed-up" | undefined> = {
  "Bug Fixes": "fix",
  Features: "new feature",
  "Performance Improvements": "speed-up",
};

/** How much changed, e.g. "1 breaking change, 15 new features, 17 fixes"; empty for nothing. */
export function summaryOf(versions: VersionChanges[]): string {
  const counts = { "breaking change": 0, "new feature": 0, fix: 0, "speed-up": 0, "other change": 0 };

  for (const { breaking, sections } of versions) {
    counts["breaking change"] += breaking.length;

    for (const [heading, items] of Object.entries(sections)) {
      counts[NOUNS[heading] ?? "other change"] += items.length;
    }
  }

  return Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([noun, count]) => plural(count, noun, noun === "fix" ? "fixes" : undefined))
    .join(", ");
}
