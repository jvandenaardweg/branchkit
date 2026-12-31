import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";

import { useDisclosure } from "../home/disclosure";
import { Glyph } from "../home/drawing";
import { $, $$ } from "../home/stage";
import { useMore } from "./use-more";

/** A part of an article. One that is `inside` belongs to the last part that isn't, and is one step in. Code in the name is between backticks. */
export interface Part {
  id: string;
  name: string;
  inside?: boolean;
}

/** How far from the top of the screen a heading counts as reached, in pixels: just below where it lands when you pick it. */
const REACHED = 204;

/** Which part the reader is in, -1 before the first one. How far they are, from 0 to 1, is in `--read`: that way most scrolling renders nothing. */
function useReader(parts: Part[]) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(-1);

  useEffect(() => {
    const read = () => {
      const starts = parts.map(({ id }) => $(`[id="${id}"]`).getBoundingClientRect().top);
      const ends = [...starts.slice(1), $(".text").getBoundingClientRect().bottom];
      const shares = starts.map((start, i) => Math.min(1, Math.max(0, (REACHED - start) / (ends[i] - start))));
      const total = shares.reduce((sum, share) => sum + share, 0) / parts.length;

      for (const nav of $$(".where, .graph", box.current as HTMLDivElement)) {
        nav.style.setProperty("--read", String(total));
      }

      // For the bar on small screens, see blog.css: if it sticks, and where it ends. Never higher than when it is right below the menu.
      const bar = $(".where", box.current as HTMLDivElement);
      const { bottom } = bar.getBoundingClientRect();

      bar.classList.toggle("sticks", bottom < innerHeight / 2);
      bar.style.setProperty("--under", `${Math.max(120, bottom)}px`);
      setAt(shares.findLastIndex((share) => share > 0));
    };

    read();
    const controller = new AbortController();

    addEventListener("scroll", read, { passive: true, signal: controller.signal });
    addEventListener("resize", read, { signal: controller.signal });

    return () => controller.abort();
  }, [parts]);

  return { box, at };
}

/**
 * Scrolls a list just so far that what is marked in it is not in the first or last quarter of what you see of it. Not with
 * `scrollIntoView`, which can move the page too.
 */
export function showMarked(list: HTMLElement) {
  const marked = list.querySelector("[aria-current]");

  if (!marked) {
    list.scrollTop = 0;

    return;
  }

  const [{ top, bottom }, edges] = [marked, list].map((part) => part.getBoundingClientRect());
  const margin = list.clientHeight / 4;

  list.scrollTop += Math.min(top - edges.top - margin, Math.max(0, bottom - edges.bottom + margin));
}

interface NavProps {
  parts: Part[];
  at: number;
  label: string;
}

const Name = ({ text }: { text: string }) => (
  <span>{text.split("`").map((part, i) => (i % 2 === 0 ? part : <code key={part}>{part}</code>))}</span>
);

/** The name of a list next to the text, or of a group in one. Every such list uses it, so they all look the same. */
export const ListName = ({ id, children }: { id?: string; children: ReactNode }) => (
  <p className="list-name" id={id}>
    {children}
  </p>
);

/** What the reader is in is `aria-current`, and what is above it is `past`. */
const Entry = ({ part: { id, name }, order }: { part: Part; order: number }) => (
  <a href={`#${id}`} className={order < 0 ? "past" : undefined} aria-current={order === 0 ? "true" : undefined}>
    <Name text={name} />
  </a>
);

interface BarListProps {
  id: string;
  label: string;
  className?: string;
  /** What the button says. */
  says: ReactNode;
  children: ReactNode;
}

/** A button in the bar at the top of small screens, which opens a list below that bar. */
export function BarList({ id, label, className, says, children }: BarListProps) {
  const { box, button, open, setOpen } = useDisclosure<HTMLElement>();
  const { part: list, more } = useMore<HTMLDivElement>();

  useEffect(() => {
    if (!open) {
      return;
    }

    // At the top of an article the bar is halfway down the screen. Right below the menu there is room for the list.
    scrollBy(0, $(".where").getBoundingClientRect().top - $(".top").offsetHeight);
    showMarked(list.current as HTMLDivElement);
  }, [open, list]);

  return (
    <nav className={className} aria-label={label} ref={box}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} ref={button}>
        {says}
      </button>
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the links in it work with the keyboard */}
      <div className="list fades" id={id} hidden={!open} data-more={more} ref={list} onClick={() => setOpen(false)}>
        {children}
      </div>
    </nav>
  );
}

/** On small screens: which part this is. All of it opens the list. */
const Bar = ({ parts, at, label }: NavProps) => (
  <BarList
    id="parts"
    label={label}
    className="parts"
    says={
      <>
        <span className="sr">{label}: </span>
        <span className="now">
          <Name text={parts[at]?.name ?? label} />
        </span>
        <Glyph name="chevron" />
      </>
    }
  >
    <ul>
      {parts.map((part, i) => (
        <li className={part.inside ? "inside" : undefined} key={part.id}>
          <Entry part={part} order={i - at} />
        </li>
      ))}
    </ul>
  </BarList>
);

/** The line from a part to the next one, 40 high. */
function lineOf(from: Part, to: Part) {
  const [a, b] = [from, to].map(({ inside }) => (inside ? 25 : 5));

  return a === b ? `M${a} 0V40` : `M${a} 0C${a} 24 ${b} 16 ${b} 40`;
}

/**
 * Next to the text on large screens, drawn as a git graph: the parts that are `inside` are a branch, which merges back. A list that is
 * too long for the screen scrolls along with the reader.
 */
function Graph({ parts, at, label }: NavProps) {
  const { part: graph, more } = useMore<HTMLElement>();

  useEffect(() => showMarked(graph.current as HTMLElement), [at, graph]);

  return (
    <nav className="graph fades" aria-labelledby="contents" style={{ "--n": parts.length } as CSSProperties} data-more={more} ref={graph}>
      <ListName id="contents">{label}</ListName>
      <ul>
        {parts.map((part, i) => {
          const next = parts.at(i + 1);

          return (
            <li className={part.inside ? "inside" : undefined} style={{ "--i": i } as CSSProperties} key={part.id}>
              {next && (
                <svg viewBox="0 0 40 40" preserveAspectRatio="none" aria-hidden="true">
                  {(part.inside || next.inside) && <path d="M5 0V40" />}
                  <path d={lineOf(part, next)} />
                  <path className="read" pathLength={1} d={lineOf(part, next)} />
                </svg>
              )}
              <Entry part={part} order={i - at} />
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

interface WithContentsProps {
  parts: Part[];
  children: ReactNode;
  label?: string;
  /** Another `BarList`, at the start of the bar. */
  before?: ReactNode;
}

/** The contents of an article, which follow the reader, with its text. `children` has every part as a heading, in a `.prose`. */
export function WithContents({ parts, children, label = "In this article", before }: WithContentsProps) {
  const { box, at } = useReader(parts);

  return (
    <div ref={box}>
      <div className="where">
        {before}
        <Bar parts={parts} at={at} label={label} />
      </div>
      <div className="with-side">
        <div className="cell side">
          <Graph parts={parts} at={at} label={label} />
        </div>
        {children}
      </div>
    </div>
  );
}
