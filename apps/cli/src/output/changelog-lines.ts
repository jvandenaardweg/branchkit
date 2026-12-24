/** What changed per version, as text. */
import type { VersionChanges } from "../changelog";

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
