import { AGENTS } from "./agents";
import { boxIn, comet, dotted, lid, sheet, solidIn, trace } from "./lines";
import type { Line } from "./lines";
import { printer } from "./printer";
import type { Solid } from "./printer";
import { $, $$, clamp, ease, ratio } from "./scenes";
import type { Stage } from "./scenes";

/** Install: one database behind the horizon, with a light that turns slowly over it. */
export function startClose({ addScene }: Stage) {
  const box = $(".close");
  const art = printer($<HTMLCanvasElement>("#close-art"));
  const shape = { k: 0.21, tier: 0.19, gap: 0.034 };
  addScene(
    box,
    9,
    () => {
      const w = box.clientWidth;
      const h = box.clientHeight;
      const r = Math.min(620, w * 0.62);
      art.layout(w, h, ratio(), [{ x: w / 2, y: h - (w > 900 ? 104 : 78) + r * shape.k, r }], w > 900 ? 6.6 : 5.4, shape, 0);
    },
    (t) => art.draw({ ink: 3, dim: 0.9, angle: 0.95 * Math.sin(t * 0.24 - 0.75) })
  );
}

/** Per action: the branch that acts, what it reports, and what the others find on a shared database. */
const ACTS = [
  { who: 0, did: "Migration applied.", rest: "Drift detected." },
  { who: 1, did: "Seed finished.", rest: "Orders replaced." },
  { who: 2, did: "Reset finished.", rest: "Data gone." },
];
const ACT_SECONDS = 6.4;

/** The point just right of a database's wall, halfway one of its three tiers. */
const wall = ({ x, y, r }: Solid, tier: number) => ({ x: x + r + 7, y: y + r * (0.18 + 0.42 * tier) });

/** The line from a branch to its database: down to the lid, or sideways to the wall when the database stands next to it. */
function wireTo(card: ReturnType<typeof boxIn>, end: { x: number; y: number }, beside: boolean) {
  const [x, y] = beside ? [card.l - 8, card.y] : [card.x, card.b + 9];
  const middle = beside ? (x + end.x) / 2 : (y + end.y) / 2;
  const bend = beside ? `${middle} ${y} ${middle} ${end.y}` : `${x} ${middle} ${end.x} ${middle}`;
  return trace(`M${x} ${y}C${bend} ${end.x} ${end.y}`);
}

/** Comparison: one action, and what it does to all three branches on both sides. */
export function startComparison({ reduced, signal, isPaused, addScene }: Stage) {
  const box = $("#story");
  const tabs = $$(".ac-bar button", box);
  const [bad, good] = $$(".ac-side", box).map((el) => ({
    el,
    art: printer($<HTMLCanvasElement>(".dots", el)),
    cards: $$(".ac-card", el),
    outs: $$(".ac-out", el),
    dbs: $$(".db", el),
    solids: [] as Solid[],
    lines: [] as Line[],
    wires: sheet($<HTMLCanvasElement>(".wires", el), 0, 0),
  }));
  const sides = [bad, good];
  let act = 0;
  let start = 0;
  let auto = !reduced;
  let shown = "";
  let wired = "";
  /** On phones the databases stand next to the branches instead of under them. */
  let beside = false;

  const paint = (landed: boolean, spread: boolean) => {
    const key = `${act}/${landed}/${spread}`;
    if (key === shown) {
      return;
    }
    shown = key;
    const { who, did, rest } = ACTS[act];
    for (const [i, tab] of tabs.entries()) {
      tab.setAttribute("aria-pressed", String(i === act));
    }
    for (const side of sides) {
      for (const [i, card] of side.cards.entries()) {
        const acted = i === who && landed;
        const hurt = side === bad && i !== who && spread;
        card.classList.toggle("did", acted);
        card.classList.toggle("hurt", hurt);
        side.outs[i].textContent = acted ? did : hurt ? rest : "No change.";
      }
    }
  };

  const scene = addScene(
    box,
    reduced ? 6 : 0,
    () => {
      wired = "";
      for (const side of sides) {
        const w = side.el.clientWidth;
        const h = side.el.clientHeight;
        side.wires = sheet($<HTMLCanvasElement>(".wires", side.el), w, h);
        side.solids = side.dbs.map((db) => solidIn(db, side.el));
        const { r } = side.solids[0];
        side.art.layout(w, h, ratio(), side.solids, r > 90 ? 5.2 : r > 45 ? 4.2 : 3);
        const sideways = side.solids[0].x < boxIn(side.cards[0], side.el).l;
        beside = sideways;
        side.lines = side.cards.map((el, i) => {
          const db = side.solids[side === good ? i : 0];
          const end = sideways ? wall(db, side === good ? 1 : i) : lid(db, side === good ? 0 : [-0.52, 0, 0.52][i]);
          return wireTo(boxIn(el, side.el), end, sideways);
        });
      }
    },
    (time) => {
      let c = time - start;
      if (auto && c > ACT_SECONDS) {
        act = (act + 1) % ACTS.length;
        start = time;
        c = 0;
      }
      if (reduced) {
        c = ACT_SECONDS - 0.5;
      }
      const { who } = ACTS[act];
      const sent = ease((c - 0.15) / 1);
      const hurt = ease((c - 1) / 1.2);
      const spread = ease((c - 1.7) / 1);
      paint(c > 1.1, c > 2.5);
      if (c < ACT_SECONDS + 1) {
        tabs[act].style.setProperty("--go", String(auto ? clamp(c / ACT_SECONDS) : 1));
      }
      const end = beside ? wall(bad.solids[0], who) : lid(bad.solids[0], [-0.5, 0, 0.5][who]);
      bad.art.draw({ angle: -0.62, slip: [0.085 * hurt, -0.06 * hurt, 0.02 * hurt], hit: [end.x, end.y, hurt * (beside ? 1.7 : 1.5)] });
      good.art.draw({
        ink: 2,
        angle: -0.62,
        sweep: [0, 1, 2].map((i) => (i === who && c > 0.95 && c < 2.6 ? ((c - 1) / 1.4) * 1.3 - 0.1 : -9)),
      });
      const lines = `${act}/${sent}/${spread}/${c < 2.2}`;
      if (lines === wired) {
        return;
      }
      wired = lines;
      for (const side of sides) {
        const { ctx } = side.wires;
        side.wires.clear();
        for (const [i, line] of side.lines.entries()) {
          dotted(ctx, line, side === good ? "#8fcbaa" : "#5f5f5a", 1.35);
          if (i === who) {
            dotted(ctx, line, side === good ? "#fff3b0" : "#f1f0ea", (f) => (f <= sent * 1.02 ? 2 : 0));
            if (c < 2.2) {
              dotted(ctx, line, "#ffffff", (f) => comet(f, sent * 1.35));
            }
          } else if (side === bad) {
            dotted(ctx, line, "#ef6a5a", (f) => (spread > 0 && 1 - f <= spread ? 2 : 0));
          }
        }
      }
    }
  );

  const choose = (i: number) => {
    auto = false;
    act = i;
    // Without motion the result is there at once.
    start = reduced || isPaused() ? scene.clock - 5.5 : scene.clock;
    scene.draw(scene.clock);
  };
  for (const [i, tab] of tabs.entries()) {
    tab.addEventListener("click", () => choose(i), { signal });
  }
}

/** Agents: the answer decides which database the agent is connected to. */
export function startAgents({ reduced, signal, isPaused, addScene }: Stage) {
  const box = $("#ag");
  const pic = $(".ag-pic", box);
  const [baseEl, ownEl] = $$(".db", pic);
  const node = $(".ag-box", pic);
  const icons = $$(".ag-one", node);
  const who = $(".ag-who", pic);
  const names = ["your agent", ...AGENTS.map(({ name }) => name)];
  const base = printer($<HTMLCanvasElement>(".ag-base", pic));
  const own = printer($<HTMLCanvasElement>(".ag-copy", pic));
  let wires = sheet($<HTMLCanvasElement>(".ag-wires", pic), 0, 0);
  let toBase: Line = [];
  let toOwn: Line = [];
  let goal = 1;
  let state = 1;
  let since = 0;
  let before = 0;
  let turn = 0;
  let loop = 0;
  let wired = "";

  const next = () => {
    turn = (turn + 1) % names.length;
    for (const [i, icon] of icons.entries()) {
      icon.classList.toggle("on", i === turn);
    }
    who.classList.add("swap");
    setTimeout(() => {
      who.textContent = names[turn];
      who.classList.remove("swap");
    }, 160);
  };

  const scene = addScene(
    pic,
    0,
    () => {
      wired = "";
      const w = pic.clientWidth;
      const h = pic.clientHeight;
      const a = solidIn(baseEl, pic);
      const n = boxIn(node, pic);
      const pitch = a.r > 80 ? 5 : 4.2;
      base.layout(w, h, ratio(), [a], pitch);
      own.layout(w, h, ratio(), [solidIn(ownEl, pic)], pitch);
      wires = sheet($<HTMLCanvasElement>(".ag-wires", pic), w, h);
      const line = (db: HTMLElement) => {
        const top = boxIn(db.parentElement ?? db, pic).b + 14;
        const { x } = boxIn(db, pic);
        const way = x < n.x ? 1 : -1;
        const from = way > 0 ? n.l - 12 : n.r + 12;
        return trace(`M${from} ${n.y}H${x + way * 12}Q${x} ${n.y} ${x} ${n.y - 12}V${top}`);
      };
      toBase = line(baseEl);
      toOwn = line(ownEl);
    },
    (t) => {
      const dt = Math.min(0.05, Math.max(0, t - before));
      before = t;
      since += dt;
      const lap = Math.floor(since / 3.4);
      if (lap > loop) {
        next();
      }
      loop = lap;
      state += Math.sign(goal - state) * Math.min(Math.abs(goal - state), dt * 1.7);
      const on = ease(state);
      const beat = (since % 3.4) / 1.5;
      const sweep = (side: number) => [goal === side && beat > 0.9 ? (beat - 1) * 1.1 - 0.1 : -9, -9, -9];
      base.draw({ ink: 0, dim: 0.82 + 0.18 * (1 - on), angle: -0.62, sweep: sweep(0) });
      own.draw({ ink: 3, dim: on, angle: -0.62, sweep: sweep(1) });
      // From 1.6 on, the comet and its tail are past the end of the line.
      const comes = Math.min(beat * 1.2, 1.6);
      const lines = `${goal}/${on}/${comes}`;
      if (lines === wired) {
        return;
      }
      wired = lines;
      wires.clear();
      dotted(wires.ctx, toBase, "#4b4b47", 1.2);
      dotted(wires.ctx, toOwn, "#4b4b47", 1.2);
      dotted(wires.ctx, toBase, "#f1f0ea", (f) => (f <= 1 - on ? 2 : 0));
      dotted(wires.ctx, toOwn, "#fff3b0", (f) => (f <= on ? 2 : 0));
      if (!reduced) {
        dotted(wires.ctx, goal ? toOwn : toBase, "#ffffff", (f) => comet(f, comes));
      }
    }
  );

  const choose = () => {
    goal = $<HTMLInputElement>("input:checked", box).value === "branched" ? 1 : 0;
    since = 0;
    box.classList.toggle("is-branched", goal === 1);
    box.classList.toggle("is-shared", goal === 0);
    if (reduced || isPaused()) {
      state = goal;
      scene.draw(scene.clock);
    }
  };
  box.addEventListener("change", choose, { signal });
  choose();
}
