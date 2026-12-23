import { CORAL, createBoard, GREEN, GREY, LID_CORAL, LID_GREEN } from "./board";
import type { Lid, Spot } from "./board";
import { $, $$, clamp, ease } from "./scenes";
import type { Stage } from "./scenes";

/*
 * One picture, in which the shared database of today turns into a database per branch. The dev database
 * stands in the middle, each branch has a side. Only one line moves at a time: white is what a branch
 * sends, coral is damage, green is a branch's own copy, pale yellow is a change.
 */
const WHITE = "#ffffff";
const SIGN = "#d5d4cb";
const PALE = "#fff3b0";
const CREAM = "#fffbe2";
const HOT = "#ffc0b7";
const MINT = "#a9f0c9";
const RAIL = "#5c5b56";

const DEV: Spot = [0, 0];
const BRANCHES = [
  { name: "checkout", spot: [-2, 6], label: [-0.85, 7.15] },
  { name: "search", spot: [6, -2], label: [7.15, -0.85] },
] as const;
/** The line between each branch and the dev database, and its length. */
const LANES: Spot[][] = [
  [
    [-0.85, 6],
    [0, 6],
    [0, 1.15],
  ],
  [
    [6, -0.85],
    [6, 0],
    [1.15, 0],
  ],
];
const LANE = 5.7;
/** The middle of the dev database's top, and how high its name stands above the floor. */
const DEV_LABEL = { spot: [-1.15, -1.15] as Spot, high: 3.4 };

/** How long each step takes, in seconds. */
const STEPS = [5.2, 6, 4.2, 5];
/** By now a step has shown what it is about. Without motion, that is the picture. */
const doneAt = (step: number) => STEPS[step] - 0.6;

/** How far `t` is between two moments, 0 to 1. */
const span = (t: number, from: number, to: number) => clamp((t - from) / (to - from));
/** The same for the three slabs of a database, one shortly after the other. */
const slabs = (t: number, from: number) => [0, 1, 2].map((i) => span(t, from + i * 0.16, from + 0.4 + i * 0.16));

type Board = ReturnType<typeof createBoard>;
/** What a branch says under its name, and which names are bright. */
interface Words {
  checkout?: string;
  search?: string;
  bright: string[];
}

function branch(board: Board, i: number, lid: Partial<Lid>, own: { rise?: number; change?: number } = {}) {
  board.tower(BRANCHES[i].spot, { skin: GREEN, rise: 0, ...own, lid: { to: LID_GREEN, k: 1, sign: PALE, ...lid } });
}

/** One database for everybody: the first branch migrates, and what comes back breaks the other. */
function shared(board: Board, t: number): Words {
  const land = 0.5 + LANE / 4.4;
  const out = land + 0.6;
  const back = out + LANE / 5;
  const slip = ease(span(t, land + 0.1, land + 0.7));
  const hurt = span(t, back - 0.1, back + 0.4);
  const toSearch = LANES[1].toReversed();
  board.line(LANES[0], LANE, RAIL, 1.5);
  board.line(LANES[0], (t - 0.5) * 4.4, WHITE, 3);
  board.line(toSearch, LANE, RAIL, 1.5);
  board.line(toSearch, (t - out) * 5, "#ef6a5a", 3);
  board.tower(DEV, { skin: GREY, to: CORAL, k: slabs(t, land), slip });
  branch(board, 0, { k: 0, sign: WHITE });
  branch(board, 1, { to: LID_CORAL, k: hurt, sign: hurt > 0.5 ? HOT : SIGN });
  board.outline(DEV, span(t, land, land + 0.7), HOT, 1 - span(t, land + 1, land + 1.5), { slip });
  return { checkout: t > land ? "Migrated." : "", search: hurt > 0.5 ? "Drift detected." : "", bright: ["checkout"] };
}

/** A copy for every branch, one after the other. Meanwhile the red leaves the dev database. */
function copies(board: Board, t: number): Words {
  const before = 1 - ease(span(t, 0, 0.7));
  const starts = [0.9, 3.2];
  board.line(LANES[0], LANE, WHITE, 3, before);
  board.line(LANES[1], LANE, "#ef6a5a", 3, before);
  for (const [i, start] of starts.entries()) {
    board.line(LANES[i].toReversed(), (t - start) * 5, "#2fbf7d", 3, 1 - span(t, start + LANE / 5 + 0.9, start + LANE / 5 + 1.3));
  }
  board.tower(DEV, { skin: GREY, to: CORAL, k: [before, before, before], slip: before });
  for (const [i, start] of starts.entries()) {
    const land = start + LANE / 5;
    const ready = span(t, land - 0.1, land + 0.3);
    const broken = i === 1 && before > 0;
    const edge = { k: span(t, land - 0.05, land + 0.4), colour: MINT, alpha: 1 - span(t, land + 1.1, land + 1.6) };
    const lid = { to: broken ? LID_CORAL : LID_GREEN, k: broken ? before : ready, sign: ready > 0.5 ? PALE : SIGN, edge };
    branch(board, i, lid, { rise: ease(span(t, land + 0.3, land + 1.1)) });
  }
  return { bright: BRANCHES.filter((_, i) => t > starts[i] && t < starts[i] + 2.2).map(({ name }) => name) };
}

/** The same migration, now in the branch's own copy. */
function apart(board: Board, t: number): Words {
  const start = 0.5;
  const land = 2.2;
  const { spot } = BRANCHES[0];
  const alpha = 1 - span(t, land + 0.8, land + 1.3);
  board.tower(DEV, { skin: GREY });
  branch(board, 0, { sign: WHITE }, { rise: 1, change: ease(span(t, land, land + 0.4)) });
  branch(board, 1, {}, { rise: 1 });
  board.outline(spot, span(t, start, land), PALE, alpha, { lid: true });
  board.outlineChange(spot, 3, span(t, land, land + 0.4), CREAM, alpha);
  return { checkout: t > land ? "Migrated." : "", bright: ["checkout"] };
}

/** Merged with git: the migration goes to the dev database. No rows leave the copy, so nothing else moves. */
function merged(board: Board, t: number): Words {
  const land = 0.7 + LANE / 3.6;
  const alpha = 1 - span(t, land + 0.8, land + 1.3);
  const change = ease(span(t, land + 0.1, land + 0.5));
  board.line(LANES[0], (t - 0.7) * 3.6, PALE, 3);
  board.tower(DEV, { skin: GREY, change });
  branch(board, 0, { sign: WHITE }, { rise: 1, change: 1 });
  branch(board, 1, {}, { rise: 1 });
  board.outline(DEV, span(t, land - 0.1, land + 0.5), CREAM, alpha, { change });
  board.outlineChange(DEV, 2, span(t, land + 0.3, land + 0.7), CREAM, alpha);
  return { checkout: t > 0.4 ? "Merged." : "Migrated.", bright: t > land ? ["checkout", "dev"] : ["checkout"] };
}

const PICTURES = [shared, copies, apart, merged];

/** Problem and solution: four steps that play one after the other. */
export function startStory({ reduced, signal, isPaused, addScene }: Stage) {
  const box = $("#story");
  const pic = $(".st-pic", box);
  const [canvas, last] = $$<HTMLCanvasElement>("canvas", pic);
  const buttons = $$(".st-steps button", box);
  const fills = buttons.map((button) => $("i", button));
  const names = $$(".st-names li", pic);
  const board = createBoard(canvas);
  /** The step that plays, and what the clock said when it began. Without motion it is the finished after. */
  let step = reduced ? 2 : 0;
  let since = reduced ? -doneAt(step) : 0;
  /** It waits on its first moment until the picture is really in view. */
  let waiting = !reduced;
  /** What was drawn last: the step, and how far it was. */
  let shown = -1;
  let at = -1;

  /** The last picture fades out over the new one. */
  const cut = () => {
    last.width = canvas.width;
    last.height = canvas.height;
    last.getContext("2d")?.drawImage(canvas, 0, 0);
    last.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 420, easing: "ease-out" });
  };

  const say = (words: Words) => {
    for (const name of names) {
      const key = name.dataset.name ?? "";
      name.classList.toggle("on", words.bright.includes(key));
      const says = key === "checkout" || key === "search" ? words[key] : "";
      for (const word of $$("b", name)) {
        word.classList.toggle("on", word.textContent === says);
      }
    }
  };

  const layout = () => {
    at = -1;
    const [w, h] = [pic.clientWidth, pic.clientHeight];
    board.layout(w, h);
    const boxes = names.map((name, i) => {
      const [width, height] = [name.offsetWidth, name.offsetHeight];
      const [x, y] = i ? board.place(BRANCHES[i - 1].label) : board.place(DEV_LABEL.spot, DEV_LABEL.high);
      const left = Math.round(Math.max(8, Math.min(w - width - 8, x - width / 2)));
      const top = Math.round(i ? y + 9 : y - height - 9);
      name.style.left = `${left}px`;
      name.style.top = `${top}px`;
      return { left, top, width, height };
    });
    board.paintFloor(boxes);
  };

  const scene = addScene(pic, 0, layout, (clock) => {
    if (waiting) {
      since = clock;
    }
    if (clock - since >= STEPS[step]) {
      since += STEPS[step];
      step = (step + 1) % STEPS.length;
      if (step === 0) {
        cut();
      }
    }
    const t = clock - since;
    if (step === shown && t === at) {
      return;
    }
    at = t;
    if (step !== shown) {
      shown = step;
      box.dataset.step = String(step);
      for (const [i, button] of buttons.entries()) {
        button.setAttribute("aria-current", i === step ? "step" : "false");
        fills[i].style.transform = i < step ? "none" : "";
      }
    }
    fills[step].style.transform = `scaleX(${(t / STEPS[step]).toFixed(4)})`;
    board.begin();
    const words = PICTURES[step](board, t);
    board.finish();
    say(words);
  });
  // The names get their place once their font is there, so they never jump.
  document.fonts.ready.then(() => pic.classList.add("ready"));

  const go = (to: number) => {
    if (!reduced) {
      cut();
    }
    waiting = false;
    step = to;
    since = scene.clock - (reduced || isPaused() ? doneAt(step) : 0);
    scene.draw(scene.clock);
  };
  for (const [i, button] of buttons.entries()) {
    button.addEventListener("click", () => go(i), { signal });
  }

  if (waiting) {
    const watcher = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          watcher.disconnect();
          waiting = false;
        }
      },
      { threshold: 0.4 }
    );
    watcher.observe(pic);
    signal.addEventListener("abort", () => watcher.disconnect());
  }
}
