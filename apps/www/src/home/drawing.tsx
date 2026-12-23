import { useId } from "react";
import type { CSSProperties, ReactNode } from "react";

/**
 * One set of line drawings for the whole page. A picture is complete before it plays: a shape with `at`
 * waits in gray, and gets its color that many seconds after the picture comes into view. Without `at` it
 * has its color from the start. Only what really happens later, like an error, isn't there yet: `Appear`.
 */

/** Quiet, white, green for what belongs to a branch, red for what breaks or was removed, amber for what still has to run. */
type Ink = "q" | "w" | "g" | "r" | "a";

const names = (...list: (string | false | undefined)[]) => list.filter(Boolean).join(" ");
const time = (at?: number, takes?: number) =>
  at === undefined ? undefined : ({ "--t": `${at}s`, "--l": takes && `${takes}s` } as CSSProperties);
const lit = (at?: number) => at !== undefined && "lit";
const round = (value: number) => Math.round(value * 10) / 10;

/** `first` is for the first screen: it waits in gray from the first paint, where the others are finished until the script runs. */
export function Picture({
  size,
  className,
  first,
  children,
}: {
  size: [number, number];
  className?: string;
  first?: boolean;
  children: ReactNode;
}) {
  return (
    <svg className={names("pic", first && "in waits", className)} viewBox={`0 0 ${size[0]} ${size[1]}`} aria-hidden="true">
      {children}
    </svg>
  );
}

export function Appear({ at, children }: { at: number; children: ReactNode }) {
  return (
    <g className="f" style={time(at)}>
      {children}
    </g>
  );
}

/** For a shape of your own: it waits in gray until `at`. */
export function Lit({ at, ink, children }: { at: number; ink: Ink; children: ReactNode }) {
  return (
    <g className={`${ink} lit`} style={time(at)}>
      {children}
    </g>
  );
}

/** The opposite of `Appear`: it is there first and leaves at `at`. */
export function Gone({ at, children }: { at: number; children: ReactNode }) {
  return (
    <g className="gone" style={time(at)}>
      {children}
    </g>
  );
}

/** It starts somewhere else: `from` there, and in another size around its middle at x, y. */
export function Move({
  at,
  from: [dx, dy],
  scale = 1,
  x = 0,
  y = 0,
  children,
}: {
  at: number;
  from: [number, number];
  scale?: number;
  x?: number;
  y?: number;
  children: ReactNode;
}) {
  const start = { "--from": `translate(${dx}px, ${dy}px) scale(${scale})`, "--stroke": 1.5 / scale, transformOrigin: `${x}px ${y}px` };
  return (
    <g className="move" style={{ ...time(at), ...start } as CSSProperties}>
      {children}
    </g>
  );
}

/** The dashed lines of the grid behind everything. */
export const Dash = ({ d }: { d: string }) => <path className="q dash" d={d} />;

/** Lines that follow each other, or go side by side, keep one pace: `takes={length / PACE}`, in units per second. */
export const PACE = 320;
/** The bright tip of a line, in seconds. home.css has it too. */
const TIP = 0.1;

interface Run {
  d: string;
  at?: number;
  takes?: number;
}
/** Something bright that runs along a line. */
export function Tip({ d, at = 0, takes = 0.7 }: Run) {
  return <path className="tip" pathLength={1} d={d} style={{ ...time(at, takes), "--tip": TIP / takes } as CSSProperties} />;
}

/** A line that draws itself, with a bright tip in front. */
export function Line({ ink, ...run }: Run & { ink: Ink }) {
  return (
    <>
      <path className={`${ink} d`} pathLength={1} d={run.d} style={time(run.at ?? 0, run.takes)} />
      <Tip {...run} />
    </>
  );
}

/** The same line, and until it is there you see where it will go. */
export const Wire = ({ at = 0, takes = 0.7, ...line }: Run & { ink: Ink }) => (
  <>
    <Gone at={at + takes}>
      <Dash d={line.d} />
    </Gone>
    <Line {...line} at={at} takes={takes} />
  </>
);

/** A database of three layers, `width` wide, with its middle at x, y. */
export function Database({
  x,
  y,
  width,
  ink,
  at,
  dashed,
}: {
  x: number;
  y: number;
  width: number;
  ink: Ink;
  at?: number;
  dashed?: boolean;
}) {
  const [rx, ry] = [round(width / 2), round(width * 0.17)];
  const [left, right] = [round(x - width / 2), round(x + width / 2)];
  const top = y - width * 0.29;
  const third = (width * 0.58) / 3;
  const rim = (layer: number) => `M${left} ${round(top + third * layer)}A${rx} ${ry} 0 0 0 ${right} ${round(top + third * layer)}`;
  const lid = `M${left} ${round(top)}A${rx} ${ry} 0 0 1 ${right} ${round(top)}A${rx} ${ry} 0 0 1 ${left} ${round(top)}`;
  const wall = `V${round(top + third * 3)}A${rx} ${ry} 0 0 0 ${right} ${round(top + third * 3)}V${round(top)}`;
  return <path className={names(ink, dashed && "dash", lit(at))} d={`${lid}${wall}${rim(1)}${rim(2)}`} style={time(at)} />;
}

/** A rounded box around a drawing. */
export function Tile({ x, y, size, ink, at, dashed }: { x: number; y: number; size: number; ink: Ink; at?: number; dashed?: boolean }) {
  return (
    <rect
      className={names(ink, "tile", dashed && "dash", lit(at))}
      x={x - size / 2}
      y={y - size / 2}
      width={size}
      height={size}
      rx={size > 120 ? 15 : 10}
      style={time(at)}
    />
  );
}

export function DatabaseTile({ at, ...place }: { x: number; y: number; size: number; ink: Ink; at?: number }) {
  return (
    <>
      <Tile {...place} at={at} />
      <Database x={place.x} y={place.y} width={place.size / 2} ink={place.ink} at={at === undefined ? undefined : at + 0.1} />
    </>
  );
}

/** On a grid of 24 by 24. To add one, draw it in lines and leave some room around it. */
const ICONS = {
  bot: "M12 8V5.500M13.300 4.200a1.300 1.300 0 1 1-2.600 0a1.300 1.300 0 0 1 2.600 0M6.500 8h11a2 2 0 0 1 2 2v7.500a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2zM9 12.500v2.500M15 12.500v2.500M2 12.500v2.500M22 12.500v2.500",
  branch:
    "M7 8.500v7M17 8.500c0 6-10 2.500-10 7M9.500 6a2.500 2.500 0 1 1-5 0a2.500 2.500 0 0 1 5 0M19.500 6a2.500 2.500 0 1 1-5 0a2.500 2.500 0 0 1 5 0M9.500 18a2.500 2.500 0 1 1-5 0a2.500 2.500 0 0 1 5 0",
  check: "M5 12.500l4.500 4.500L19 7.500",
  clock: "M12 7.500V12l3 2M20 12a8 8 0 1 1-16 0a8 8 0 0 1 16 0",
  cloud: "M7.500 18.500a4 4 0 0 1-.5-8a5.500 5.500 0 0 1 10.500 1a3.500 3.500 0 0 1 0 7z",
  copy: "M9 9h11v11H9zM15 9V4H4v11h5",
  file: "M6 3.500h8l4 4v13H6zM14 3.500v4h4",
  folder: "M3.500 18.500v-13h6l2 2.500h9v10.500z",
  lock: "M8 11V8a4 4 0 0 1 8 0v3M5.500 11h13v9h-13zM12 14.500v2",
  prompt: "M5 7l5 5-5 5M13 17h6",
  spark:
    "M12 3.500c.8 5.300 3.200 7.700 8.500 8.500c-5.300 .8-7.700 3.200-8.500 8.500c-.8-5.300-3.200-7.700-8.500-8.500c5.300-.8 7.700-3.200 8.500-8.500z",
  table: "M4 5h16v14H4zM4 10h16M10 10v9",
};
export type IconName = keyof typeof ICONS | "database";
export const ICON_NAMES = ["database", ...Object.keys(ICONS)] as IconName[];

export function Icon({ name, x, y, size, ink, at }: { name: IconName; x: number; y: number; size: number; ink: Ink; at?: number }) {
  if (name === "database") {
    return <Database x={x} y={y} width={size} ink={ink} at={at} />;
  }
  const scale = size / 24;
  return (
    <g className={names(ink, lit(at))} style={time(at)}>
      <path transform={`translate(${x - size / 2} ${y - size / 2}) scale(${scale})`} strokeWidth={1.5 / scale} d={ICONS[name]} />
    </g>
  );
}

export function IconTile({
  icon,
  at,
  dashed,
  ...place
}: {
  icon: IconName;
  x: number;
  y: number;
  size: number;
  ink: Ink;
  at?: number;
  dashed?: boolean;
}) {
  return (
    <>
      <Tile {...place} at={at} dashed={dashed} />
      <Icon {...place} name={icon} size={place.size / 2} at={at === undefined ? undefined : at + 0.1} />
    </>
  );
}

/** A line that leaves a green box and turns quiet on the way. A dashed one fades in, the other draws itself. */
export function Fade({
  from: [x1, y1],
  to: [x2, y2],
  d = `M${x1} ${y1}L${x2} ${y2}`,
  dashed,
  at = 0,
}: {
  from: [number, number];
  to: [number, number];
  d?: string;
  dashed?: boolean;
  at?: number;
}) {
  const id = useId();
  return (
    <>
      <Gone at={at + 0.7}>
        <Dash d={d} />
      </Gone>
      <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={x1} y1={y1} x2={x2} y2={y2}>
        <stop className="g" stopColor="currentColor" />
        <stop className="q" offset={1} stopColor="currentColor" />
      </linearGradient>
      <path className={dashed ? "dash f" : "d"} pathLength={dashed ? undefined : 1} stroke={`url(#${id})`} d={d} style={time(at)} />
    </>
  );
}

/** One layer of a stack, a flat disc with the middle of its top at x, y. Draw a stack from the bottom up. */
export function Layer({
  x,
  y,
  width,
  height,
  ink,
  at,
  dashed,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  ink: Ink;
  at?: number;
  dashed?: boolean;
}) {
  const [rx, ry] = [width / 2, round(width * 0.12)];
  const [left, right] = [x - rx, x + rx];
  return (
    <path
      className={names(ink, dashed ? "dash" : "tile", lit(at))}
      d={`M${left} ${y}A${rx} ${ry} 0 0 1 ${right} ${y}V${y + height}A${rx} ${ry} 0 0 1 ${left} ${y + height}ZM${right} ${y}A${rx} ${ry} 0 0 1 ${left} ${y}`}
      style={time(at)}
    />
  );
}

/** Where a line enters a box. `solid` makes it a commit, a migration or a changed value. */
export function Dot({ x, y, ink, at, r = 4.5, solid }: { x: number; y: number; ink: Ink; at?: number; r?: number; solid?: boolean }) {
  return <circle className={names(ink, solid ? "solid" : "dot", lit(at))} cx={x} cy={y} r={r} style={time(at)} />;
}

export function Halo({ x, y, ink, at, r = 17 }: { x: number; y: number; ink: "g" | "r"; at: number; r?: number }) {
  return <circle className={`${ink} halo f`} cx={x} cy={y} r={r} style={time(at)} />;
}

interface LabelProps {
  x: number;
  y: number;
  children: string;
  /** Without an ink it is quiet, but lighter than a quiet line. */
  ink?: Exclude<Ink, "q">;
  big?: boolean;
  at?: number;
  anchor?: "start" | "middle" | "end";
}
export function Label({ x, y, children, ink, big, at, anchor = "middle" }: LabelProps) {
  return (
    <text className={names(ink, big && "big", lit(at))} x={x} y={y} textAnchor={anchor} style={time(at)}>
      {children}
    </text>
  );
}

export const Bar = ({ x, y, width }: { x: number; y: number; width: number }) => (
  <rect className="bar" x={round(x)} y={round(y)} width={round(width)} height={6} rx={3} />
);
const Box = ({ x, y, width, height, r = 4 }: { x: number; y: number; width: number; height: number; r?: number }) => (
  <rect x={round(x)} y={round(y)} width={round(width)} height={round(height)} rx={r} />
);

interface Inside {
  x: number;
  y: number;
  w: number;
  h: number;
}
const APPS = {
  checkout: ({ x, y, w, h }: Inside) => (
    <>
      <Box x={x} y={y} width={w} height={h * 0.26} />
      <Bar x={x + 10} y={y + h * 0.13 - 3} width={w * 0.34} />
      <Box x={x} y={y + h * 0.36} width={w} height={h * 0.26} />
      <Bar x={x + 10} y={y + h * 0.49 - 3} width={w * 0.5} />
      <rect className="button" x={round(x + w * 0.62)} y={round(y + h * 0.76)} width={round(w * 0.38)} height={round(h * 0.24)} rx={4} />
    </>
  ),
  search: ({ x, y, w, h }: Inside) => (
    <>
      <Box x={x} y={y} width={w} height={h * 0.28} r={round(h * 0.14)} />
      <Bar x={x + 14} y={y + h * 0.14 - 3} width={w * 0.42} />
      <circle cx={x + w - 17} cy={round(y + h * 0.14 - 1)} r={4.5} />
      <path d={`M${x + w - 13.5} ${round(y + h * 0.14 + 2.5)}l4 4`} />
      {[0.8, 0.94, 0.62].map((part, i) => (
        <Bar key={part} x={x + w * (1 - part)} y={y + h * (0.5 + i * 0.21)} width={w * part} />
      ))}
    </>
  ),
  emails: ({ x, y, w, h }: Inside) =>
    [0.72, 0.5, 0.62].map((part, i) => {
      const middle = round(y + h * (0.13 + i * 0.37));
      return (
        <g key={part}>
          <circle cx={x + 9} cy={middle} r={8} />
          <Bar x={x + 28} y={middle - 7} width={w * part * 0.6} />
          <Bar x={x + 28} y={middle + 4} width={w * part} />
        </g>
      );
    }),
  invoices: ({ x, y, w, h }: Inside) => (
    <>
      <Box x={x} y={y} width={w} height={h} />
      <path d={[1, 2, 3].map((i) => `M${x} ${round(y + (h * i) / 4)}h${w}`).join("")} />
      <path d={[0.44, 0.74].map((part) => `M${round(x + w * part)} ${y}v${h}`).join("")} />
      {[0.22, 0.3, 0.26, 0.34].map((part, i) => (
        <Bar key={part} x={x + 9} y={y + h * (0.125 + i / 4) - 3} width={w * part} />
      ))}
    </>
  ),
};

interface Place {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A window with nothing in it, with its middle at x, y. */
export function Window({ x, y, width, height, ink = "q", children }: Place & { ink?: Ink; children?: ReactNode }) {
  const [left, top] = [x - width / 2, y - height / 2];
  return (
    <g className={`${ink} app`}>
      <rect className="tile" x={left} y={top} width={width} height={height} rx={8} />
      <path d={`M${left} ${top + 24}h${width}`} />
      {[13, 23, 33].map((dx) => (
        <circle key={dx} className="speck" cx={left + dx} cy={top + 12} r={2.4} />
      ))}
      {children}
    </g>
  );
}

/** The app of a branch. What is in the window stays dim until `at`, when it has a database. */
export function AppWindow({ app, at, ...place }: Place & { app: keyof typeof APPS; at?: number }) {
  const { x, y, width, height } = place;
  return (
    <Window {...place}>
      <g className={names(at !== undefined && "wake")} style={time(at)}>
        {APPS[app]({ x: x - width / 2 + 16, y: y - height / 2 + 40, w: width - 32, h: height - 56 })}
      </g>
    </Window>
  );
}
