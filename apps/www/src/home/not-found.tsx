import { useEffect } from "react";
import type { CSSProperties } from "react";

import { startCopy } from "./copy";
import { Dash, Dot, Fade, Glyph, Line, Lit, Picture, round, Wire } from "./drawing";
import { DOCS, External, Footer } from "./parts";
import { $$, startAll } from "./stage";
import type { Stage } from "./stage";
import { isTap, replay } from "./start";
import { Out, TopBar } from "./top-bar";

type Point = [x: number, y: number];

const PAGES = [
  { name: "Homepage", text: "What Branchkit does, and how to install it.", href: "/" },
  { name: "Docs", text: "Every command, flag and setting.", href: DOCS },
  { name: "Blog", text: "Guides about git branches, migrations and coding agents.", href: "/blog" },
];

/** A line through these points, with round corners. A closed one goes back to where it began. */
function through(points: Point[], radius: number, closed = false) {
  const towards = ([x, y]: Point, [toX, toY]: Point) => {
    const far = Math.hypot(toX - x, toY - y);
    const part = Math.min(radius / far, 0.5);

    return `${round(x + (toX - x) * part)} ${round(y + (toY - y) * part)}`;
  };

  const steps = points.map((point, i) => {
    const [before, after] = [points.at(i - 1) as Point, points[(i + 1) % points.length]];

    if (!closed && (i === 0 || i === points.length - 1)) {
      return point.map(round).join(" ");
    }

    return `${towards(point, before)}Q${point.map(round).join(" ")} ${towards(point, after)}`;
  });

  return `M${steps.join("L")}${closed ? "Z" : ""}`;
}

interface Digit {
  x: number;
  y: number;
  /** At 1 it is 250 high. */
  size: number;
  /** When the line gets there, and how long it takes to go around. */
  at: number;
  takes: number;
}

/** The inside of a digit is gray until the line is around it, and then dark, like the square of a database. */
const Inside = ({ edge, hole, at, takes }: Pick<Digit, "at" | "takes"> & { edge: string; hole: string }) => (
  <>
    <path className="rest" d={edge} />
    <path className="g deep lit filled" d={edge + hole} style={{ "--t": `${at + takes * 0.7}s` } as CSSProperties} />
    <Lit ink="g" at={at + takes * 0.5}>
      <path d={hole} />
    </Lit>
  </>
);

/** Its left tip is at x and its top at y. The line comes in at one side, goes around both ways and leaves at the other. */
function Four({ x, y, size, at, takes, from }: Digit & { from: "left" | "right" }) {
  const place = (points: Point[]) => points.map(([right, down]): Point => [x + right * size, y + down * size]);
  const radius = 11 * size;

  const [start, end]: Point[] = [
    [200, 175],
    [0, 175],
  ];

  const over: Point[] = [
    [200, 150],
    [170, 150],
    [170, 0],
    [112, 0],
    [0, 150],
  ];

  const under: Point[] = [
    [200, 200],
    [170, 200],
    [170, 250],
    [120, 250],
    [120, 200],
    [0, 200],
  ];

  const hole: Point[] = [
    [62.4, 150],
    [120, 150],
    [120, 72.9],
  ];

  return (
    <>
      <Inside
        edge={through(place([...over, ...under.toReversed()]), radius, true)}
        hole={through(place(hole), radius * 0.7, true)}
        at={at}
        takes={takes}
      />
      {[over, under].map((side) => {
        const way = place([start, ...side, end]);

        return <Line key={side.length} d={through(from === "left" ? way.toReversed() : way, radius)} ink="g" at={at} takes={takes} />;
      })}
    </>
  );
}

/** Its top is at x, y. The line comes in there, and goes down both sides. */
function Zero({ x, y, size, at, takes }: Digit) {
  const side = (to: 1 | -1, inset = 0) => {
    const [radius, turn] = [round((95 - inset) * size), to === 1 ? 1 : 0];
    const [top, bottom] = [y + inset * size, y + (250 - inset) * size];

    return `M${x} ${round(top)}a${radius} ${radius} 0 0 ${turn} ${to * radius} ${radius}V${round(bottom - radius)}a${radius} ${radius} 0 0 ${turn} ${-to * radius} ${radius}`;
  };

  return (
    <>
      <Inside edge={side(1) + side(-1)} hole={side(1, 50) + side(-1, 50)} at={at} takes={takes} />
      <Line d={side(1)} ink="g" at={at} takes={takes} />
      <Line d={side(-1)} ink="g" at={at} takes={takes} />
    </>
  );
}

interface Layout {
  className: string;
  width: number;
  height: number;
  /** The middle of the 0, the top of the number, and how large it is: at 1 it is 250 high. */
  x: number;
  y: number;
  size: number;
  /** Between two digits. */
  gap: number;
  /** Where the line goes down to the links. home.css has it too. */
  rail: number;
  /** Of the line, in units per second. */
  pace: number;
}

/** Where everything is, and when the line gets there. In a 0 of size 1 it goes 358 down each side, and the 4 is next to it after 229. */
function plan(layout: Layout) {
  const { height, x, y, size, gap, rail, pace } = layout;
  const line = y + 175 * size;
  const left = x - 295 * size - gap;
  const zero = 0.35 + y / pace;
  const sides = zero + (229 * size) / pace;
  const fours = sides + gap / pace;
  const out = fours + (370 * size) / pace;

  return { ...layout, line, left, right: x + 95 * size + gap, zero, sides, fours, out, links: out + (left - rail + height - line) / pace };
}

const WIDE = plan({ className: "wide", width: 1240, height: 312, x: 620, y: 43, size: 0.9, gap: 52, rail: 50, pace: 600 });
const NARROW = plan({ className: "narrow", width: 358, height: 190, x: 189, y: 40, size: 0.42, gap: 15, rail: 30, pace: 340 });

/** One line draws all three digits. It comes in at the top of the 0, and leaves at the bottom, on its way to the links. */
function NotFoundNumber(layout: ReturnType<typeof plan>) {
  const { className, width, height, x, y, size, gap, rail, pace, line, left, right, zero, sides, fours, out, links } = layout;
  const [wide, foot] = [200 * size, round(y + 250 * size)];
  /** From the middle of the 0 to its side, at the height of the line. */
  const side = 92.9 * size;
  const bend = Math.min(26, (left - rail) * 0.7);
  const four = { y, size, at: fours, takes: (370 * size) / pace };
  const stems = [left, right].map((at) => round(at + 145 * size));

  return (
    <Picture size={[width, height]} className={className} first>
      <Dash
        d={`M${x} ${foot}V${height}M-20 ${line}H${rail}${stems.map((stem) => `M${stem} -20V${y}M${stem} ${foot}V${height}`).join("")}`}
      />
      <Wire d={`M${x} 0V${y}`} ink="g" at={zero - y / pace} takes={y / pace} />
      <Wire d={`M${round(x - side)} ${line}H${round(left + wide)}`} ink="g" at={sides} takes={gap / pace} />
      <Wire d={`M${round(x + side)} ${line}H${round(right)}`} ink="g" at={sides} takes={gap / pace} />
      <Zero x={x} y={y} size={size} at={zero} takes={(358 * size) / pace} />
      <Four {...four} x={left} from="right" />
      <Four {...four} x={right} from="left" />
      <Wire
        d={`M${round(left)} ${line}H${round(rail + bend)}Q${rail} ${line} ${rail} ${round(line + bend)}V${height}`}
        ink="g"
        at={out}
        takes={links - out}
      />
      <Fade from={[right + wide, line]} to={[width, line]} at={out} />
      <Dot x={x} y={y} ink="g" at={zero} />
      {[x - side, x + side].map((at) => (
        <Dot key={at} x={round(at)} y={line} ink="g" at={sides} />
      ))}
      {[left + wide, right].map((at) => (
        <Dot key={at} x={round(at)} y={line} ink="g" at={fours} />
      ))}
      {[left, right + wide].map((at) => (
        <Dot key={at} x={round(at)} y={line} ink="g" at={out} />
      ))}
    </Picture>
  );
}

/** The line next to the texts, as high as what it is in. It starts `at` seconds after it left the number. The last one ends at its dot. */
function Rail({ at, takes, dot, last }: { at: number; takes: number; dot?: boolean; last?: boolean }) {
  const place = { x1: 0, x2: 0, y1: 0, y2: last ? "50%" : "100%" };
  const time = (more = 0) => ({ "--t": `calc(var(--links) + ${round((at + more) * 100) / 100}s)`, "--l": `${takes}s` }) as CSSProperties;

  return (
    <svg className="pic in waits rail" aria-hidden="true">
      <line className="q dash gone" style={time(takes)} {...place} />
      <line className="g d" pathLength={1} style={time()} {...place} />
      <line className="tip" pathLength={1} style={{ ...time(), "--tip": 0.1 / takes } as CSSProperties} {...place} />
      {dot && <circle className="g dot lit" cy="50%" r={4.5} style={time(last ? takes : takes / 2)} />}
    </svg>
  );
}

/** The number and the line to the links are one animation. A tap on the number plays all of it again. */
function startNumber({ reduced, signal }: Stage) {
  if (reduced) {
    return;
  }

  const parts = $$(".lost main .pic");

  document.documentElement.classList.add("plays");

  for (const part of parts) {
    part.classList.remove("waits");
    part.addEventListener("click", () => isTap() && replay(parts), { signal });
  }
}

const startNotFound = () => startAll({ number: startNumber, copy: startCopy });

/** For an address without a page. */
export function NotFoundPage() {
  useEffect(startNotFound, []);

  return (
    <div className="lost">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <TopBar />
      <main id="main">
        <div className="body" style={{ "--wide": `${WIDE.links}s`, "--narrow": `${NARROW.links}s` } as CSSProperties}>
          <div className="cell panel">
            <NotFoundNumber {...WIDE} />
            <NotFoundNumber {...NARROW} />
          </div>
          <div className="cell words">
            <Rail at={0} takes={0.28} />
            <h1>This page doesn’t exist.</h1>
            <p>The link may be old, or there’s a typo in the address.</p>
          </div>
          {PAGES.map(({ name, text, href }, i) => {
            const last = i === PAGES.length - 1;
            const Link = href === DOCS ? External : "a";

            return (
              <Link className="cell exit" href={href} key={name}>
                <Rail at={0.28 + i * 0.17} takes={last ? 0.085 : 0.17} dot last={last} />
                <b>{name}</b>
                <span>{text}</span>
                {href === DOCS ? <Out /> : <Glyph name="next" />}
              </Link>
            );
          })}
        </div>
      </main>
      <Footer />
      <div className="sr" role="status" aria-live="polite" id="live" />
    </div>
  );
}
