/** The plural suffix for `count` items: `` for exactly one, `s` otherwise. */
export function plural(count: number): string {
  return count === 1 ? "" : "s";
}
