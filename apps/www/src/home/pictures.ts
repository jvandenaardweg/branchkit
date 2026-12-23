import { AGENTS } from "./agents";
import { boxIn, comet, dotted, sheet, solidIn, trace } from "./lines";
import type { Line } from "./lines";
import { printer } from "./printer";
import { $, $$, ease, ratio } from "./scenes";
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
