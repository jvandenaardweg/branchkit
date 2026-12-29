/**
 * Deterministic fallback-tile colors for projects without a GitHub avatar.
 *
 * Ten hue-spaced stops from Tailwind's default palette, tinted for the dark UI
 * (solid -500 fill + white monogram). A project's color hashes
 * from its name, then probes forward past colors already taken by earlier list
 * entries, so no two projects share a color until all ten are in use.
 */
const AVATAR_TILE_CLASSES = [
  "bg-rose-500 text-white",
  "bg-orange-500 text-white",
  "bg-amber-500 text-white",
  "bg-lime-500 text-white",
  "bg-emerald-500 text-white",
  "bg-teal-500 text-white",
  "bg-sky-500 text-white",
  "bg-blue-500 text-white",
  "bg-violet-500 text-white",
  "bg-fuchsia-500 text-white",
] as const;

function hashName(name: string): number {
  let hash = 0;

  for (const char of name) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  }

  return hash;
}

/**
 * Tile classes per project id. Assignment order follows the list (store order, so
 * appending a project never recolors existing ones); once every color is taken,
 * later projects reuse their hash-preferred color rather than probing forever.
 */
export function avatarTileClasses(projects: readonly { id: string; name: string }[]): Map<string, string> {
  const taken = new Set<number>();
  const byId = new Map<string, string>();

  for (const project of projects) {
    let index = hashName(project.name) % AVATAR_TILE_CLASSES.length;

    if (taken.size < AVATAR_TILE_CLASSES.length) {
      while (taken.has(index)) {
        index = (index + 1) % AVATAR_TILE_CLASSES.length;
      }
    }

    taken.add(index);
    byId.set(project.id, AVATAR_TILE_CLASSES[index]);
  }

  return byId;
}
