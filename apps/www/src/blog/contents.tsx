import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";

import { $, $$ } from "../home/stage";

/** A part of an article. One that is `inside` belongs to the last part that isn't, and is one step in. */
export interface Part {
  id: string;
  name: string;
  inside?: boolean;
}

/** How far from the top of the screen a heading counts as reached, in pixels: just below where it lands when you pick it. */
const REACHED = 180;

/** Which part the reader is in, -1 before the first one. How far they are, from 0 to 1, is in `--read`: that way most scrolling renders nothing. */
function useReader(parts: Part[]) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(-1);
  useEffect(() => {
    const read = () => {
      const starts = parts.map(({ id }) => $(`#${id}`).getBoundingClientRect().top);
      const ends = [...starts.slice(1), $(".prose").getBoundingClientRect().bottom];
      const shares = starts.map((start, i) => Math.min(1, Math.max(0, (REACHED - start) / (ends[i] - start))));
      const total = shares.reduce((sum, share) => sum + share, 0) / parts.length;
      for (const nav of $$("nav", box.current as HTMLDivElement)) {
        nav.style.setProperty("--read", String(total));
      }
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

interface NavProps {
  parts: Part[];
  at: number;
}

/** What the reader is in is `aria-current`, and what is above it is `past`. */
const Entry = ({ part: { id, name }, order }: { part: Part; order: number }) => (
  <a href={`#${id}`} className={order < 0 ? "past" : undefined} aria-current={order === 0 ? "true" : undefined}>
    {name}
  </a>
);

/** On small screens: a bar that stays on top and says which part this is. All of it opens the list. */
function Bar({ parts, at }: NavProps) {
  const nav = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) {
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const onKey = ({ key }: KeyboardEvent) => {
      if (key === "Escape") {
        setOpen(false);
        button.current?.focus({ preventScroll: true });
      }
    };
    /** A tap, or the focus, on something else on the page. */
    const onOther = ({ target }: Event) => {
      if (!nav.current?.contains(target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKey, { signal });
    document.addEventListener("pointerdown", onOther, { signal });
    document.addEventListener("focusin", onOther, { signal });
    return () => controller.abort();
  }, [open]);
  return (
    <nav className="where" aria-label="In this article" ref={nav}>
      <button type="button" aria-expanded={open} aria-controls="parts" onClick={() => setOpen(!open)} ref={button}>
        <span className="sr">In this article: </span>
        <span className="now">{parts[at]?.name ?? "In this article"}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m7 10 5 5 5-5" />
        </svg>
      </button>
      <ul id="parts" hidden={!open} onClick={() => setOpen(false)}>
        {parts.map((part, i) => (
          <li className={part.inside ? "inside" : undefined} key={part.id}>
            <Entry part={part} order={i - at} />
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The line from a part to the next one, 40 high. */
function lineOf(from: Part, to: Part) {
  const [a, b] = [from, to].map(({ inside }) => (inside ? 25 : 5));
  return a === b ? `M${a} 0V40` : `M${a} 0C${a} 24 ${b} 16 ${b} 40`;
}

/** Next to the text on large screens, drawn as a git graph: the parts that are `inside` are a branch, which merges back. */
const Graph = ({ parts, at }: NavProps) => (
  <nav className="graph" aria-labelledby="contents" style={{ "--n": parts.length } as CSSProperties}>
    <p className="small" id="contents">
      In this article
    </p>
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

/** The contents of an article, which follow the reader, with its text. `children` has every part as a heading, in a `.prose`. */
export function WithContents({ parts, children }: { parts: Part[]; children: ReactNode }) {
  const { box, at } = useReader(parts);
  return (
    <div ref={box}>
      <Bar parts={parts} at={at} />
      <div className="with-side">
        <div className="cell side">
          <Graph parts={parts} at={at} />
        </div>
        {children}
      </div>
    </div>
  );
}
