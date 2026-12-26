import { DatabaseTile, Dot, Icon, Label, Tile, Wire } from "../home/drawing";
import type { IconName, Ink } from "../home/drawing";

/** What it is, its place from 0 to 1, its color, and the number that the explanation has for it. */
type Thing = [icon: IconName, x: number, y: number, ink: Ink, number: number];
/** A line between two things, by their place in the list. It can bend: up is less than 0. */
type Link = [from: number, to: number, ink: Ink, bend?: number];

/** A picture as data, so the same one can be drawn on a small and on a wide sheet. */
export interface Scene {
  things: Thing[];
  lines: Link[];
  /** A number for the last line. */
  mark?: [x: number, y: number, number: number];
}

/** From a place in a scene to one on the sheet. */
export type Place = (x: number, y: number) => [x: number, y: number];

export const round = (value: number) => Math.round(value * 10) / 10;

/** Seconds that a line takes. */
const TAKES = 0.55;

/** When everything gets its color: a line leaves right after what it comes from, and what it goes to lights up as it arrives. */
export function timesOf({ things, lines }: Scene) {
  const thing = things.map(() => 0.35);
  const line: number[] = [];
  const reached = new Set([0]);
  for (const [from, to] of lines) {
    const leaves = thing[from] + 0.15;
    line.push(leaves);
    if (!reached.has(to)) {
      thing[to] = leaves + TAKES;
      reached.add(to);
    }
  }
  return { thing, line };
}

/** The sheet: a frame with a ruler along its top and its left side. */
export function Sheet({ size: [width, height], edge }: { size: [number, number]; edge: number }) {
  const ruler = (length: number, tick: (at: number, long: number) => string) =>
    Array.from({ length: Math.floor((length - 2 * edge - 12) / 10) }, (_, i) => tick(edge + 10 + i * 10, i % 5 ? 5 : 10)).join("");
  return (
    <>
      <rect className="q" x={edge} y={edge} width={width - 2 * edge} height={height - 2 * edge} rx={2} />
      <path className="q" d={ruler(width, (x, long) => `M${x} ${edge}v${long}`) + ruler(height, (y, long) => `M${edge} ${y}h${long}`)} />
    </>
  );
}

/** Without `at`, the lines don't wait for each other. */
export function Lines({ scene: { things, lines }, place, at }: { scene: Scene; place: Place; at?: number[] }) {
  return lines.map(([from, to, ink, bend = 0], i) => {
    const [[, x1, y1], [, x2, y2]] = [things[from], things[to]];
    const middle = (x1 + x2) / 2;
    // The curve comes three quarters of the way to the two points that pull it.
    const pull = bend / 0.75;
    const [start, ...curve] = [place(x1, y1), place(middle, y1 + pull), place(middle, y2 + pull), place(x2, y2)];
    return <Wire d={`M${start.join(" ")}C${curve.join(" ")}`} ink={ink} at={at?.[i]} takes={TAKES} key={`${from} ${to}`} />;
  });
}

/** A thing in its box. */
export function Box({ icon, size, ...place }: { icon: IconName; x: number; y: number; size: number; ink: Ink; at?: number }) {
  if (icon === "database") {
    return <DatabaseTile size={size} {...place} />;
  }
  return (
    <>
      <Tile size={size} {...place} />
      <Icon name={icon} size={round(size * 0.56)} {...place} />
    </>
  );
}

/** A number in a circle. */
export function Mark({ x, y, r, at, children }: { x: number; y: number; r: number; at?: number; children: number }) {
  return (
    <g className="bare num">
      <Dot x={x} y={y} ink="w" r={r} at={at} />
      <Label x={x} y={round(y + r * 0.43)} ink="w" at={at}>
        {children}
      </Label>
    </g>
  );
}
