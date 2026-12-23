import { boxIn, sheet } from "./lines";
import { $, $$, clamp, ease } from "./scenes";
import type { Stage } from "./scenes";

/** One round, in seconds: diff has read every row, `promote` is typed, it runs, the picture goes, and it starts over. */
const READ = 1.7;
const TYPE = 3.4;
const RUN = 4.6;
const END = 10.2;
const LAP = 10.8;

const SAME = "#4b4a44";
const ADDED = "#2fbf7d";
const REMOVED = "#e0604f";
const PROMOTED = "#8ad8b1";

const between = (t: number, from: number, to: number) => clamp((t - from) / (to - from));

function typed(t: number) {
  if (t < TYPE) {
    return "diff";
  }
  const erased = Math.floor((t - TYPE) / 0.06);
  return erased < 4 ? "diff".slice(0, 4 - erased) : "promote".slice(0, Math.max(0, Math.floor((t - TYPE - 0.3) / 0.075)));
}

/** Evenly spread lines, one for every row, with the three that differ and room for the label next to each. */
function spread(field: ReturnType<typeof boxIn>, small: boolean, width: number, labels: HTMLElement[]) {
  const [step, down, long, thick] = small ? [21, 10, 15, 3] : [31, 12, 23, 4];
  const cols = Math.floor((field.w + step - long) / step);
  const rows = Math.floor((field.b - field.t + down - thick) / down);
  const across = (field.w - long) / (cols - 1);
  const lefts = small ? [0.3, 0.07, 0.3] : [0.13, 0.41, 0.69];
  const tops = small ? [0.17, 0.5, 0.83] : [0.2, 0.5, 0.8];
  const spots = labels.map((label, n) => {
    const last = Math.floor((width - 10 - label.offsetWidth - field.l) / across) - 1;
    // The first is only in the branch's copy, the second in both, the third only in the dev database.
    return { col: Math.max(0, Math.min(last, Math.round(lefts[n] * cols))), row: Math.round(tops[n] * rows), was: n > 0, is: n < 2 };
  });
  const lines = Array.from({ length: cols * rows }, (_, n) => {
    const [col, row] = [n % cols, Math.floor(n / cols)];
    return { x: field.l + col * across, y: field.t + row * down, spot: spots.find((s) => s.col === col && s.row === row) };
  });
  return { across, long, thick, lines, left: field.l, span: field.w };
}

/** Diff and promote: every row of the dev database as a line, the ones that differ, and the branch's copy that replaces it. */
export function startPromote({ reduced, addScene }: Stage) {
  const box = $("#rows");
  const command = $(".pr-cmd", box);
  const word = $("b", command);
  const picture = $(".pr-pic", box);
  const canvas = $<HTMLCanvasElement>("canvas", picture);
  const labels = $$(".pr-tag", picture);
  let field: ReturnType<typeof spread> | undefined;
  let paper = sheet(canvas, 0, 0);
  let drawn = "";

  const paint = (reach: number, cut: number) => {
    const key = `${reach}/${cut}`;
    if (!field || key === drawn) {
      return;
    }
    drawn = key;
    const { across, long, thick, lines } = field;
    const { ctx } = paper;
    paper.clear();
    ctx.fillStyle = "#007d48";
    ctx.fillRect(0, 0, cut, picture.clientHeight);
    if (cut > 0 && cut < picture.clientWidth) {
      ctx.fillStyle = "#fff3b0";
      ctx.fillRect(cut - 2, 0, 3, picture.clientHeight);
    }
    let label = 0;
    for (const { x, y, spot } of lines) {
      const promoted = x + long / 2 < cut;
      const read = x + long < reach;
      if (spot) {
        const tag = labels[label++];
        tag.classList.toggle("off", !read || (promoted && !spot.is));
        tag.classList.toggle("now", promoted);
        if (promoted ? !spot.is : !spot.was && !read) {
          continue;
        }
        if (promoted || read) {
          ctx.fillStyle = promoted ? "#fff" : spot.is ? ADDED : REMOVED;
          ctx.fillRect(x - 2, y - 2, long + 4, thick + 4);
          if (!promoted && spot.was && spot.is) {
            ctx.fillStyle = REMOVED;
            ctx.fillRect(x - 2, y - 2, long / 2 + 2, thick + 4);
          }
          continue;
        }
      }
      // The columns that diff has just read are still lit.
      const light = 1 - (reach - x) / (across * 4);
      const lit = !promoted && light > 0 && light <= 1;
      ctx.globalAlpha = promoted ? 0.72 : lit ? 0.25 + 0.75 * light : 1;
      ctx.fillStyle = promoted ? PROMOTED : lit ? "#f1f0ea" : SAME;
      ctx.fillRect(x, y, long, thick);
      ctx.globalAlpha = 1;
    }
  };

  addScene(
    box,
    0,
    () => {
      const w = picture.clientWidth;
      paper = sheet(canvas, w, picture.clientHeight);
      field = spread(boxIn($(".pr-field", picture), picture), box.clientWidth < 700, w, labels);
      drawn = "";
      $(".pr-total", command).textContent = field.lines.length.toLocaleString("en");
      for (const [n, { x, y }] of field.lines.filter((line) => line.spot).entries()) {
        labels[n].style.left = `${Math.round(x + field.across)}px`;
        labels[n].style.top = `${Math.round(y + field.thick / 2)}px`;
      }
    },
    (clock) => {
      if (!field) {
        return;
      }
      // Without motion the picture is the finished diff.
      const time = reduced ? READ * 1.5 : clock % LAP;
      // Out of sight, everything goes back to the diff at once.
      const again = time > END + 0.32;
      const t = again ? 0 : time;
      const text = typed(t);
      if (word.textContent !== text) {
        word.textContent = text;
      }
      command.classList.toggle("typing", t >= TYPE && t < RUN);
      box.classList.toggle("blank", time > END && time < LAP - 0.1);
      box.classList.toggle("reset", again && time < LAP - 0.1);
      box.classList.toggle("go", t >= RUN);
      box.classList.toggle("done", t >= RUN + 1.2);
      // Once every row is read, the light is well past the last one.
      const read = t < READ ? ease(between(t, 0.25, READ)) : 2;
      paint(field.left + read * field.span, ease(between(t, RUN + 0.1, RUN + 1.7)) * picture.clientWidth);
    }
  );
}
