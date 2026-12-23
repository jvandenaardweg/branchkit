import { sheet } from "./lines";
import { $, $$, ease } from "./scenes";
import type { Stage } from "./scenes";

/** One round, in seconds: diff has read every row, `promote` is typed, it runs, the picture goes, and it starts over. */
const READ = 1.7;
const TYPE = 3.4;
const RUN = 4.6;
const END = 10.2;
const LAP = 10.8;

const SAME = "#4b4b47";
const ADDED = "#2fbf7d";
const REMOVED = "#e0604f";
const PROMOTED = "#63bf94";

function typed(t: number) {
  if (t < TYPE) {
    return "diff";
  }
  const erased = Math.floor((t - TYPE) / 0.06);
  return erased < 4 ? "diff".slice(0, 4 - erased) : "promote".slice(0, Math.max(0, Math.floor((t - TYPE - 0.3) / 0.075)));
}

/** Evenly spread lines, one for every row. The three that differ have a label, and get a place with room for it. */
function spread(w: number, h: number, tags: HTMLElement[]) {
  const small = w < 700;
  const [step, down, long, thick, edge] = small ? [21, 10, 15, 3, 20] : [31, 12, 23, 4, 32];
  const cols = Math.floor((w - 2 * edge + step - long) / step);
  const rows = Math.floor((h - 2 * edge + down - thick) / down);
  const across = (w - 2 * edge - long) / (cols - 1);
  const lefts = small ? [0.3, 0.07, 0.3] : [0.13, 0.41, 0.69];
  const tops = small ? [0.17, 0.5, 0.83] : [0.2, 0.5, 0.8];
  const spots = tags.map((tag, n) => {
    const last = Math.floor((w - 10 - tag.offsetWidth - edge) / across) - 1;
    const at = Math.round(tops[n] * rows) * cols + Math.min(last, Math.round(lefts[n] * cols));
    // The first is only in the branch's copy, the second in both, the third only in the dev database.
    return { tag, at, was: n > 0, is: n < 2 };
  });
  const lines = Array.from({ length: cols * rows }, (_, n) => ({
    x: edge + (n % cols) * across,
    y: edge + Math.floor(n / cols) * down,
    spot: spots.find(({ at }) => at === n),
  }));
  return { w, h, across, long, thick, edge, lines };
}

/** Diff and promote: every row of the dev database as a line, the ones that differ, and the branch's copy that replaces it. */
export function startPromote({ reduced, addScene }: Stage) {
  const box = $("#rows");
  const command = $(".pr-cmd", box);
  const word = $("b", command);
  const total = $(".pr-total", command);
  const picture = $(".pr-pic", box);
  const canvas = $<HTMLCanvasElement>("canvas", picture);
  const tags = $$(".pr-tag", picture);
  let field: ReturnType<typeof spread> | undefined;
  let paper = sheet(canvas, 0, 0);
  let drawn = "";

  /** How far diff has read, and how far the branch's copy has come in: from 0 on the left to 1 on the right. */
  const paint = (read: number, promoted: number) => {
    const key = `${read}/${promoted}`;
    if (!field || key === drawn) {
      return;
    }
    drawn = key;
    const { w, h, across, long, thick, edge, lines } = field;
    const { ctx } = paper;
    const reach = edge + read * (w - 2 * edge);
    const cut = promoted * w;
    paper.clear();
    ctx.fillStyle = "#007d48";
    ctx.fillRect(0, 0, cut, h);
    if (cut > 0 && cut < w) {
      ctx.fillStyle = "#fff3b0";
      ctx.fillRect(cut - 2, 0, 3, h);
    }
    for (const { x, y, spot } of lines) {
      const after = x + long / 2 < cut;
      const known = x + long < reach;
      if (spot) {
        const { tag, was, is } = spot;
        tag.classList.toggle("off", !known || (after && !is));
        tag.classList.toggle("now", after);
        if (after ? is : known) {
          ctx.fillStyle = after ? "#fff" : is ? ADDED : REMOVED;
          ctx.fillRect(x - 2, y - 2, long + 4, thick + 4);
          if (!after && was && is) {
            ctx.fillStyle = REMOVED;
            ctx.fillRect(x - 2, y - 2, long / 2 + 2, thick + 4);
          }
        }
        if (after || known || !was) {
          continue;
        }
      }
      // The columns that diff has just read are still lit.
      const light = 1 - (reach - x) / (across * 4);
      const lit = !after && light > 0 && light <= 1;
      ctx.globalAlpha = lit ? 0.25 + 0.75 * light : 1;
      ctx.fillStyle = after ? PROMOTED : lit ? "#f1f0ea" : SAME;
      ctx.fillRect(x, y, long, thick);
      ctx.globalAlpha = 1;
    }
  };

  addScene(
    box,
    // Without motion the picture is the finished diff.
    reduced ? TYPE - 1 : 0,
    () => {
      drawn = "";
      field = spread(picture.clientWidth, picture.clientHeight, tags);
      paper = sheet(canvas, field.w, field.h);
      total.textContent = field.lines.length.toLocaleString("en");
      for (const { x, y, spot } of field.lines) {
        if (spot) {
          spot.tag.style.left = `${Math.round(x + field.across)}px`;
          spot.tag.style.top = `${Math.round(y + field.thick / 2)}px`;
        }
      }
    },
    (clock) => {
      const time = clock % LAP;
      const blank = time > END && time < LAP - 0.1;
      // Once the picture is gone, everything goes back to the diff at once.
      const again = time > END + 0.32;
      const t = again ? 0 : time;
      const text = typed(t);
      if (word.textContent !== text) {
        word.textContent = text;
      }
      command.classList.toggle("typing", t >= TYPE && t < RUN);
      box.classList.toggle("blank", blank);
      box.classList.toggle("reset", blank && again);
      box.classList.toggle("done", t >= RUN + 1.2);
      // Once every row is read, the light is well past the last one.
      paint(t < READ ? ease((t - 0.25) / (READ - 0.25)) : 2, ease((t - RUN - 0.1) / 1.6));
    }
  );
}
