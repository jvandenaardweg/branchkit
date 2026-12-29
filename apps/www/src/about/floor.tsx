import { useId } from "react";
import type { CSSProperties } from "react";

import { Lit, Picture, round, Wire } from "../home/drawing";

/** A place in the room. One unit is one square of the floor: x goes to the right, y up and z away from you. */
type Point = [x: number, y: number, z: number];
/** A place on the floor. */
type Spot = [x: number, z: number];
/** A place in the picture. */
type Flat = [x: number, y: number];

interface Copy {
  name: string;
  spot: Spot;
  /** Its line goes to the back first, and then to the side. */
  behind?: boolean;
}
interface View {
  size: [number, number];
  camera: { from: Point; to: Point; zoom: number };
  /** Where the picture has what the camera looks at. */
  middle: Flat;
  main: Spot;
  copies: Copy[];
  /** The part of the floor that is there. */
  floor: { left: number; right: number; near: number; far: number };
}

const WIDE: View = {
  size: [1240, 520],
  camera: { from: [0, 6.2, -11.4], to: [0, 0.2, 0.8], zoom: 1060 },
  middle: [620, 262],
  main: [0, -1.3],
  copies: [
    { name: "add-sale", spot: [4.5, -0.6] },
    { name: "new-cart", spot: [3.3, 4.6], behind: true },
    { name: "fix-tax", spot: [-4.5, -0.6] },
    { name: "add-login", spot: [-3.3, 4.6], behind: true },
  ],
  floor: { left: -11, right: 11, near: -5, far: 9 },
};

/** For a phone, from the side, with one copy less. */
const NARROW: View = {
  size: [390, 304],
  camera: { from: [-2.4, 7.4, -9], to: [0.2, 0.2, 1], zoom: 440 },
  middle: [190, 152],
  main: [-0.3, -1.2],
  copies: [
    { name: "add-sale", spot: [3.1, -1.2] },
    { name: "fix-tax", spot: [2.3, 3.4], behind: true },
    { name: "new-cart", spot: [-2.8, 3.4], behind: true },
  ],
  floor: { left: -7, right: 7, near: -5, far: 9 },
};

/** The plate under it, from its middle to a side and how thick it is, and the database itself. */
const MAIN = { plate: 1.6, low: 0.17, radius: 1.12, height: 1.95 };
const COPY = { plate: 1, low: 0.11, radius: 0.62, height: 1.05 };

const minus = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point, b: Point): Point => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Point) => a.map((side) => side / Math.hypot(...a)) as Point;

/** Gives the place in the picture for a place in the room: what is farther away is smaller. */
function look({ camera: { from, to, zoom }, middle }: View) {
  const ahead = unit(minus(to, from));
  const right = unit(cross([0, 1, 0], ahead));
  const up = cross(ahead, right);

  return (...point: Point): Flat => {
    const way = minus(point, from);
    const scale = zoom / dot(way, ahead);

    return [middle[0] + dot(way, right) * scale, middle[1] - dot(way, up) * scale];
  };
}

type See = ReturnType<typeof look>;

const line = (points: Flat[]) => `M${points.map(([x, y]) => `${round(x)} ${round(y)}`).join("L")}`;
const area = (points: Flat[]) => `${line(points)}Z`;

/** The same numbers every time, so the squares are the same in every browser. */
function numbers() {
  let last = 11;

  return () => {
    last = (last * 16_807) % 2_147_483_647;

    return last / 2_147_483_647;
  };
}

/** How far a spot is from a rectangle, to the side and to the back. Inside it is less than zero. */
const beside = ([x, z]: Spot, [ax, az]: Spot, [bx, bz]: Spot): Spot => [
  Math.max(Math.min(ax, bx) - x, x - Math.max(ax, bx)),
  Math.max(Math.min(az, bz) - z, z - Math.max(az, bz)),
];

const fromPlate = (spot: Spot, [x, z]: Spot, plate: number) => Math.max(...beside(spot, [x - plate, z - plate], [x + plate, z + plate]));
const fromLine = (spot: Spot, a: Spot, b: Spot) => Math.hypot(...beside(spot, a, b).map((far) => Math.max(0, far)));

/** The three places of a line over the floor: your dev database, the corner and the copy. */
const wayTo = ([x, z]: Spot, { spot, behind }: Copy): Spot[] => [[x, z], behind ? [x, spot[1]] : [spot[0], z], spot];

/** The color comes from your dev database, at this many squares a second. */
const SPEED = 6.6;
const secondsTo = ([x, z]: Spot, main: Spot) => Math.hypot(x - main[0], z - main[1]) / SPEED;

const STEP = 0.2;
const GREENS = ["#2fbf7d", "#17a567", "#0a8f55", "#3fd693"];
const BRIGHT = "#7ff0bb";

/** The green squares: close to your dev database, along the lines and around the copies. Those that light up together, in the same green, are one shape. */
function squares({ size: [width, height], main, copies, floor }: View, see: See) {
  const random = numbers();
  const lines = copies.map((copy) => wayTo(main, copy));
  const shapes = new Map<string, { at: number; color: string; alpha: number; d: string }>();

  for (let z = floor.near; z < floor.far; z += STEP) {
    for (let x = floor.left; x < floor.right; x += STEP) {
      const [chance, tint, large] = [random(), random(), random()];
      const spot: Spot = [x + STEP / 2, z + STEP / 2];
      const toMain = fromPlate(spot, main, MAIN.plate);
      const toCopy = Math.min(...copies.map((copy) => fromPlate(spot, copy.spot, COPY.plate)));
      const toLine = Math.min(...lines.flatMap(([a, b, c]) => [fromLine(spot, a, b), fromLine(spot, b, c)]));

      // The chance of a square here: almost always right next to something, and less and less farther away.
      const share = Math.max(
        toMain < STEP * 1.4 ? 0.97 : 0.7 * Math.exp((STEP - toMain) / 0.42),
        toLine < STEP * 0.75 ? 0.92 : 0.5 * Math.exp(-toLine / 0.24),
        toCopy < STEP ? 0.62 : 0.34 * Math.exp(-toCopy / 0.3)
      );

      if (Math.min(toMain, toCopy) < 0.02 || share < 0.035 || chance > share) {
        continue;
      }

      const half = (STEP / 2) * (0.62 + 0.26 * large);
      const [left, right, near, far] = [spot[0] - half, spot[0] + half, spot[1] - half, spot[1] + half];
      const corners = [see(left, 0, near), see(right, 0, near), see(right, 0, far), see(left, 0, far)];

      // The edge of the picture would cut it off.
      if (corners.some((corner) => corner[0] < 0 || corner[0] > width || corner[1] > height)) {
        continue;
      }

      const at = round(secondsTo(spot, main));
      const color = tint < 0.05 ? BRIGHT : GREENS[Math.floor(tint * GREENS.length)];
      const alpha = Math.ceil(Math.min(1, 0.3 + share * 0.75) * 4) / 4;
      const key = `${at} ${color} ${alpha}`;

      shapes.set(key, { at, color, alpha, d: (shapes.get(key)?.d ?? "") + area(corners) });
    }
  }

  return [...shapes];
}

/** A database on a plate, from the back to the front. */
function Database({
  spot: [x, z],
  shape: { plate, low, radius, height },
  view,
  see,
}: {
  spot: Spot;
  shape: typeof MAIN;
  view: View;
  see: See;
}) {
  const [fromX, , fromZ] = view.camera.from;
  const corner = (side: number, end: number, y: number) => see(x + side * plate, y, z + end * plate);
  const edge = (angle: number, y: number) => see(x + Math.cos(angle) * radius, y, z + Math.sin(angle) * radius);
  // The half of a ring that you see: from where the sight just touches it on one side to where it does on the other.
  const toward = Math.atan2(fromZ - z, fromX - x);
  const reach = Math.acos(radius / Math.hypot(fromX - x, fromZ - z));
  const front = (y: number) => Array.from({ length: 33 }, (_, i) => edge(toward + (i / 16 - 1) * reach, y));
  const lid = Array.from({ length: 48 }, (_, i) => edge((i / 24) * Math.PI, low + height));
  const top = area([corner(-1, -1, low), corner(1, -1, low), corner(1, 1, low), corner(-1, 1, low)]);
  const edges = area([corner(-1, -1, low), corner(1, -1, low), corner(1, -1, 0), corner(-1, -1, 0)]);
  // You also see a side of the plate, unless it is straight in front of you.
  const end = Math.sign(fromX - x);
  const side = Math.abs(fromX - x) > plate ? area([corner(end, -1, low), corner(end, 1, low), corner(end, 1, 0), corner(end, -1, 0)]) : "";
  const body = area([...front(low), ...front(low + height).toReversed()]);

  // Each shape is see-through, so the color of the lines is in it too. The patch hides what is behind it.
  return (
    <>
      <path className="patch" d={top + edges + side} />
      <path className="face" d={top} />
      <path className="face dark" d={edges + side} />
      <path className="patch" d={body + area(lid)} />
      <path className="face dark" d={body} />
      <path className="face light" d={area(lid)} />
      <path d={line(front(low + height / 3)) + line(front(low + (height / 3) * 2))} />
    </>
  );
}

function Drawing({ view, className }: { view: View; className: string }) {
  const id = useId();
  const see = look(view);
  const { main, copies, floor } = view;
  const across = (z: number): Flat[] => [see(floor.left, 0, z), see(floor.right, 0, z)];
  const along = (x: number): Flat[] => [see(x, 0, floor.near), see(x, 0, floor.far)];
  const from = (start: number, end: number) => Array.from({ length: end - start + 1 }, (_, i) => start + i);
  const grid = [...from(floor.near, floor.far).map(across), ...from(floor.left, floor.right).map(along)];
  const below = see(main[0], 0, main[1] - MAIN.plate);

  return (
    <Picture size={view.size} className={className} first>
      {/* The floor has no edge. */}
      <radialGradient id={`${id}fade`}>
        <stop offset={0.35} stopColor="#fff" />
        <stop offset={1} stopColor="#000" />
      </radialGradient>
      <mask id={id}>
        <rect width={view.size[0]} height={view.size[1]} stroke="none" fill={`url(#${id}fade)`} />
      </mask>
      <g mask={`url(#${id})`}>
        <path className="tiles" d={grid.map(line).join("")} />
      </g>
      {squares(view, see).map(([key, { at, color, alpha, d }]) => (
        <path className="g lit square" style={{ "--t": `${at}s`, "--color": color } as CSSProperties} fillOpacity={alpha} d={d} key={key} />
      ))}
      {copies.map((copy) => (
        <Wire ink="g" d={line(wayTo(main, copy).map(([x, z]) => see(x, 0, z)))} takes={secondsTo(copy.spot, main)} key={copy.name} />
      ))}
      {/* The ones at the back first, so that what is in front covers them. Your dev database is the closest. */}
      {copies
        .toSorted((a, b) => b.spot[1] - a.spot[1])
        .map((copy) => {
          const [x, z] = copy.spot;
          // Its name is above it, because something in front can cover what is below.
          const above = see(x, COPY.low + COPY.height, z + COPY.radius);

          return (
            <Lit ink="g" at={round(secondsTo(copy.spot, main))} key={copy.name}>
              <Database spot={copy.spot} shape={COPY} view={view} see={see} />
              <text className="w lit" x={round(above[0])} y={round(above[1]) - 13} textAnchor="middle">
                {copy.name}
              </text>
            </Lit>
          );
        })}
      <g className="w">
        <Database spot={main} shape={MAIN} view={view} see={see} />
        <text x={round(below[0])} y={round(below[1]) + 32} textAnchor="middle">
          main
        </text>
      </g>
    </Picture>
  );
}

/** Your dev database in the middle, and a copy of it for every branch. The text next to it says the same. */
export const Floor = () => (
  <div className="floor">
    <Drawing view={WIDE} className="wide" />
    <Drawing view={NARROW} className="narrow" />
  </div>
);
