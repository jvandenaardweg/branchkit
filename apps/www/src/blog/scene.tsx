import { DatabaseTile, Icon, Tile, Wire } from "../home/drawing";
import type { IconName, Ink } from "../home/drawing";

/** What it is, its place from 0 to 1, and its color. */
export type Thing = [icon: IconName, x: number, y: number, ink: Ink];
/** With the number that the explanation has for it. */
type Numbered = [...Thing, number: number];
/** A line between two things, by their place in the list. */
type Link = [from: number, to: number, ink: Ink];

/** A picture as data, so the same one can be drawn on a small and on a wide sheet. */
export interface Scene<T = Numbered> {
  things: T[];
  lines: Link[];
}

/** From a place in a scene to one on the sheet. */
export type Place = (x: number, y: number) => [x: number, y: number];

export const round = (value: number) => Math.round(value * 10) / 10;

export function Lines({ scene: { things, lines }, place }: { scene: Scene<Thing | Numbered>; place: Place }) {
  return lines.map(([from, to, ink]) => {
    const [[, x1, y1], [, x2, y2]] = [things[from], things[to]];
    const middle = (x1 + x2) / 2;
    const [start, ...curve] = [place(x1, y1), place(middle, y1), place(middle, y2), place(x2, y2)];
    return <Wire d={`M${start.join(" ")}C${curve.join(" ")}`} ink={ink} key={`${from} ${to}`} />;
  });
}

/** A thing in its box. */
export function Box({ icon, size, ...place }: { icon: IconName; x: number; y: number; size: number; ink: Ink }) {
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
