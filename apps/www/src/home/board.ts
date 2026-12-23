import { clamp, ease, ratio } from "./scenes";

/** A place on the floor. `a` runs to the lower right, `b` to the lower left, and a square of the floor is 2 by 2. */
export type Spot = readonly [a: number, b: number];

/** A box on the page, in css pixels inside the picture. */
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The colours of a slab: its top, left and right face, the dots printed on them, and how dense those are. */
interface Skin {
  faces: string[];
  dots: number[];
  dense: number[];
  edge: string;
}

export interface Tower {
  skin: Skin;
  /** The skin that arrives, and how far it has per slab. */
  to?: Skin;
  k?: number[];
  /** How far the middle slab is knocked out of line. */
  slip?: number;
  /** How far the slabs have come up out of the floor. */
  rise?: number;
  /** How far a changed layer has come in, under the lid or under the top slab. */
  change?: number;
  lid?: Lid;
}

/** What a line round a database has to follow. */
interface Outline {
  slip?: number;
  change?: number;
  lid?: boolean;
}

/** The plate with the branch sign. */
export interface Lid {
  to: Skin;
  k: number;
  sign: string;
  edge?: { k: number; colour: string; alpha: number };
}

type Point = [x: number, y: number];

const hex = (colour: string) => [1, 3, 5].map((i) => Number.parseInt(colour.slice(i, i + 2), 16));
const pixel = (colour: string) => {
  const [r, g, b] = hex(colour);
  return ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
};
const mix = (from: string, to: string, k: number) => {
  const [p, q] = [hex(from), hex(to)];
  return `rgb(${p.map((v, i) => Math.round(v + (q[i] - v) * clamp(k))).join(" ")})`;
};
const skin = (faces: string[], dots: string[], dense: number[], edge: string): Skin => ({ faces, dots: dots.map(pixel), dense, edge });

export const GREY = skin(["#32322f", "#1f1f1d", "#141413"], ["#c9c8c0", "#94938b", "#6d6c66"], [0.74, 0.5, 0.26], "#8b8a83");
export const CORAL = skin(["#8a322d", "#55201f", "#2f1414"], ["#ff8f83", "#ef6a5a", "#c4534a"], [0.8, 0.6, 0.34], "#ffa195");
export const GREEN = skin(["#1c8a55", "#00663b", "#00391f"], ["#fff3b0", "#2fbf7d", "#1d9c62"], [0.86, 0.6, 0.34], "#fff3b0");
const YELLOW = skin(["#e9dc94", "#a4995c", "#6c643a"], ["#ffffff", "#fff3b0", "#d6c978"], [0.5, 0.5, 0.3], "#fffbe2");
const LID = skin(["#232321", "#191917", "#111110"], ["#6d6c66", "#8b8a83", "#55544f"], [0.26, 0.5, 0.3], "#7d7c75");
export const LID_CORAL = skin(["#4d2020", "#4a1b1a", "#2a1212"], ["#ef6a5a", "#ef6a5a", "#c4534a"], [0.44, 0.66, 0.4], "#ff8f83");
export const LID_GREEN = skin(["#0c3b26", "#00522f", "#00301c"], ["#2fbf7d", "#2fbf7d", "#1d9c62"], [0.34, 0.6, 0.34], "#5fd8a0");
const CORE = skin(["#0e0e0d", "#0a0a09", "#080807"], [], [], "#0e0e0d");

/** The size of a database, in units. */
const SIDE = 2.3;
const SLAB = 0.8;
const GAP = 0.2;
const PLATE = 0.3;
const LAYER = 0.34;
/** How far a slab that is out of line sticks out. */
const SLIP = 0.45;
/** What the picture spans, in units from the dev database, and the room for names above and below it in css pixels. */
const SPAN = { x: 10.4, up: 4.7, down: 3.5 };
const OVER = 40;
const UNDER = 54;

/** Which of 64 even steps a dot has to pass before it is printed. */
const THRESHOLD = Array.from({ length: 64 }, (_, i) => {
  let value = 0;
  for (let bit = 0; bit < 3; bit++) {
    const x = (i >> bit) & 1;
    const y = (i >> (bit + 3)) & 1;
    value = value * 4 + (x ^ y) * 2 + y;
  }
  return (value + 0.5) / 64;
});
const threshold = (x: number, y: number) => THRESHOLD[(y & 7) * 8 + (x & 7)];

const even = (v: number) => Math.round(v / 2) * 2;

function context(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("no canvas");
  }
  return ctx;
}

/**
 * Databases made of printed dots, on a floor of thin lines that fades out towards the edges. The floor has
 * its own canvas and is drawn once, and a database is only drawn again when it changes, so this also runs
 * well without a graphics chip.
 */
export function createBoard(ground: HTMLCanvasElement, canvas: HTMLCanvasElement) {
  const page = context(canvas);
  const floor = context(ground);
  /** One pixel per dot, and the same dots at full size. Both are as large as one database. */
  const small = context(document.createElement("canvas"));
  const dots = context(document.createElement("canvas"));
  /** The databases as they were last drawn, by their place. */
  const towers = new Map<string, { ctx: CanvasRenderingContext2D; key: string }>();
  /** What this frame shows, and what the last one did. */
  let frame: { key: string; draw: () => void }[] = [];
  let shown = "";
  /** Where the faces of a slab go: the database that is being drawn. */
  let ctx = page;
  /** Lines and signs that go over its dots. */
  let over: (() => void)[] = [];
  let dpr = 1;
  /** A dot is this many device pixels wide. Everything below is measured in dots. */
  let dot = 2;
  let unit = 1;
  let ox = 0;
  let oy = 0;
  let slab = 0;
  let gap = 0;
  let plate = 0;
  let layer = 0;
  /** The corner and size of the database that is being drawn. */
  let fromX = 0;
  let fromY = 0;
  let columns = 0;
  let rows = 0;
  let image = new ImageData(1, 1);
  let px = new Uint32Array(1);
  let round: CanvasPattern | null = null;

  const at = (a: number, b: number, z = 0): Point => [ox + (a - b), oy + (a + b) / 2 - z];
  const plot = (to: CanvasRenderingContext2D, points: Point[]) => {
    for (const [i, [x, y]] of points.entries()) {
      to[i ? "lineTo" : "moveTo"](x * dot, y * dot);
    }
  };
  const width = () => 2 * even((SIDE * unit) / 2);
  /** With everything a database can have: its slabs, a changed layer and a lid. */
  const tallest = () => 3 * (slab + gap) + layer + gap + plate;
  const corner = ([a, b]: Spot): Spot => [even(a * unit) - width() / 2, even(b * unit) - width() / 2];

  function layout(w: number, h: number) {
    dpr = ratio();
    const side = w < 520 ? 7 : 22;
    const size = Math.min((w - side * 2) / (SPAN.x * 2), (h - OVER - UNDER) / (SPAN.up + SPAN.down), 46);
    dot = Math.max(2, Math.round((size < 27 ? 2 : 3) * dpr));
    unit = (size * dpr) / dot;
    ground.width = Math.round(w * dpr);
    ground.height = Math.round(h * dpr);
    canvas.width = ground.width;
    canvas.height = ground.height;
    ox = Math.round(((w / 2) * dpr) / dot);
    oy = Math.round((((h + OVER - UNDER) / 2) * dpr) / dot + ((SPAN.up - SPAN.down) / 2) * unit);
    slab = Math.round(unit * SLAB);
    gap = Math.max(2, Math.round(unit * GAP));
    plate = Math.max(3, Math.round(unit * PLATE));
    layer = Math.max(3, Math.round(unit * LAYER));
    columns = 2 * width() + even(unit * SLIP) + 4;
    rows = width() + tallest() + even(unit * SLIP) + 4;
    small.canvas.width = columns;
    small.canvas.height = rows;
    dots.canvas.width = columns * dot;
    dots.canvas.height = rows * dot;
    image = small.createImageData(columns, rows);
    px = new Uint32Array(image.data.buffer);
    towers.clear();
    shown = "";
    const cell = context(document.createElement("canvas"));
    cell.canvas.width = dot;
    cell.canvas.height = dot;
    if (dot < 5) {
      cell.fillRect(0, 0, dot - 1, dot - 1);
    } else {
      cell.arc(dot / 2, dot / 2, dot * 0.43, 0, 7);
      cell.fill();
    }
    round = dots.createPattern(cell.canvas, "repeat");
  }

  /** Draws the floor once. Its lines are softer behind the names. */
  function paintFloor(names: Rect[]) {
    const far = 40 * unit;
    floor.strokeStyle = "#4a4944";
    floor.lineWidth = Math.max(1, dpr * 0.75);
    floor.beginPath();
    for (let n = -20; n <= 20; n++) {
      const v = even(2 * n * unit);
      plot(floor, [at(v, -far), at(v, far)]);
      plot(floor, [at(-far, v), at(far, v)]);
    }
    floor.stroke();

    const fade = floor.createRadialGradient(0, 0, 0, 0, 0, 1);
    for (let i = 0; i <= 10; i++) {
      fade.addColorStop(i / 10, `rgb(0 0 0 / ${1 - ease((i / 10 - 0.3) / 0.7)})`);
    }
    floor.save();
    floor.globalCompositeOperation = "destination-in";
    floor.translate(ground.width / 2, ground.height / 2);
    floor.scale(Math.min(ground.width * 0.56, unit * dot * 13), ground.height * 0.56);
    floor.fillStyle = fade;
    floor.fillRect(-9, -9, 18, 18);
    floor.restore();

    floor.globalCompositeOperation = "destination-out";
    floor.fillStyle = "rgb(0 0 0 / .3)";
    for (const { left, top, width: w, height: h } of names) {
      for (let m = 9; m > -9; m -= 2) {
        floor.beginPath();
        floor.roundRect((left - m - 2) * dpr, (top - m + 2) * dpr, (w + 2 * m + 4) * dpr, (h + 2 * m - 4) * dpr, 10 * dpr);
        floor.fill();
      }
    }
  }

  /** Shows what was asked for since the last call, unless that is what is already there. */
  function show() {
    const key = frame.map((part) => part.key).join(",");
    if (key !== shown) {
      shown = key;
      page.clearRect(0, 0, canvas.width, canvas.height);
      for (const { draw } of frame) {
        draw();
      }
    }
    frame = [];
  }
  const ask = (key: unknown[], draw: () => void) => frame.push({ key: JSON.stringify(key), draw });

  /** A line along the floor through `way`, drawn up to `to` units from its start. */
  function drawLine(way: readonly Spot[], to: number, colour: string, wide: number, alpha: number) {
    let rest = to * unit;
    if (rest <= 0 || alpha <= 0) {
      return;
    }
    const corners = way.map(([a, b]) => [even(a * unit), even(b * unit)]);
    const points = [at(corners[0][0], corners[0][1])];
    for (let i = 1; i < corners.length && rest > 0; i++) {
      const [[a, b], [c, d]] = [corners[i - 1], corners[i]];
      const length = Math.abs(c - a) + Math.abs(d - b);
      const part = Math.min(1, rest / length);
      points.push(at(a + (c - a) * part, b + (d - b) * part));
      rest -= length;
    }
    page.globalAlpha = alpha;
    page.strokeStyle = colour;
    page.lineWidth = wide * dpr * Math.max(1, (unit * dot) / dpr / 25);
    page.lineJoin = "miter";
    page.lineCap = "butt";
    page.beginPath();
    plot(page, points);
    page.stroke();
    page.globalAlpha = 1;
  }

  /** One slab. `a`, `b` is its back corner, `z` how high it lies and `h` how thick it is. */
  function box(a: number, b: number, z: number, w: number, h: number, from: Skin, to = from, k = 0) {
    const [x, y] = at(a, b, z + h);
    const east: Point = [x + w, y + w / 2];
    const front: Point = [x, y + w];
    const west: Point = [x - w, y + w / 2];
    const down = ([p, q]: Point): Point => [p, q + h];
    const faces = [
      [[x, y] as Point, east, front, west],
      [west, front, down(front), down(west)],
      [front, east, down(east), down(front)],
    ];
    for (const [i, face] of faces.entries()) {
      ctx.fillStyle = mix(from.faces[i], to.faces[i], k);
      ctx.beginPath();
      plot(ctx, face);
      ctx.fill();
    }
    ctx.strokeStyle = mix(from.edge, to.edge, k);
    ctx.lineWidth = Math.max(1, dpr * 0.9);
    ctx.lineJoin = "round";
    ctx.beginPath();
    plot(ctx, [west, [x, y], east, front, west, down(west), down(front), down(east), east]);
    plot(ctx, [front, down(front)]);
    ctx.stroke();

    // The dots. A solid takes away the ones behind it, also along its edges.
    for (let row = Math.max(fromY, Math.floor(y)); row <= Math.min(fromY + rows - 1, Math.ceil(y + w + h)); row++) {
      for (let column = Math.max(fromX, x - w); column < Math.min(fromX + columns, x + w); column++) {
        const dx = column + 0.5 - x;
        const dy = row + 0.5 - y;
        const slope = Math.abs(dx) / 2;
        // How far below the top face this dot is.
        const v = dy + slope - w;
        if (dy < slope || v > h) {
          continue;
        }
        const above = v <= 0;
        const inside = above ? dy - slope > 1 && v < -1 : v > 1 && v < h - 1 && Math.abs(dx) > 0.5;
        const face = above ? 0 : dx < 0 ? 1 : 2;
        const tone = [1.12 - (0.34 * dy) / w, 1.2 - (0.5 * v) / h, 1.3 - (0.7 * v) / h][face];
        const now = k > threshold((column >> 1) + 5, (row >> 1) + 3) ? to : from;
        px[(row - fromY) * columns + column - fromX] = inside && now.dense[face] * tone > threshold(column, row) ? now.dots[face] : 0;
      }
    }
  }

  /** The edges of a slab, drawn from its front corner upwards, both ways round. A slab with another one on it only shows its front ones. */
  function edges([a, b]: Spot, z: number, h: number, k: number, colour: string, wide: number, alpha: number, covered = false) {
    if (k <= 0 || alpha <= 0) {
      return;
    }
    const w = width();
    const p = (s: number, t: number, high: number) => at(a + w * s, b + w * t, z + high);
    const end = covered ? p(1, 1, h) : p(0, 0, h);
    const paths = [
      [p(1, 1, 0), p(0, 1, 0), p(0, 1, h), end],
      [p(1, 1, 0), p(1, 0, 0), p(1, 0, h), end],
      covered ? [p(1, 1, 0), p(1, 1, h)] : [p(1, 1, 0), p(1, 1, h), p(0, 1, h)],
      covered ? [] : [p(1, 1, h), p(1, 0, h)],
    ];
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = colour;
    ctx.lineWidth = wide * dpr;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    for (const path of paths) {
      const lengths = path.slice(1).map(([x, y], i) => Math.hypot(x - path[i][0], y - path[i][1]));
      let rest = k * lengths.reduce((sum, v) => sum + v, 0);
      const points = path.slice(0, 1);
      for (const [i, length] of lengths.entries()) {
        if (rest > 0) {
          const part = Math.min(1, rest / length);
          points.push([path[i][0] + (path[i + 1][0] - path[i][0]) * part, path[i][1] + (path[i + 1][1] - path[i][1]) * part]);
          rest -= length;
        }
      }
      plot(ctx, points);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  /** The branch sign, flat on a lid. */
  function sign([a, b]: Spot, z: number, colour: string, under: string) {
    const w = width();
    const p = (s: number, t: number) => at(a + w * s, b + w * t, z).map((v) => v * dot) as Point;
    const node = (s: number, t: number) => {
      ctx.moveTo(...p(s + 0.075, t));
      for (let i = 1; i <= 28; i++) {
        const turn = (i / 28) * Math.PI * 2;
        ctx.lineTo(...p(s + 0.075 * Math.cos(turn), t + 0.075 * Math.sin(turn)));
      }
      ctx.closePath();
    };
    const size = unit * dot * SIDE;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    // First a wider one in the colour of the lid, which keeps the dots off the sign.
    for (const [paint, more] of [
      [under, size * 0.09],
      [colour, 0],
    ] as const) {
      ctx.strokeStyle = paint;
      ctx.fillStyle = paint;
      ctx.lineWidth = Math.max(1.5 * dpr, size * 0.042) + more;
      ctx.beginPath();
      ctx.moveTo(...p(0.24, 0.66));
      ctx.lineTo(...p(0.76, 0.66));
      ctx.moveTo(...p(0.34, 0.66));
      ctx.bezierCurveTo(...p(0.52, 0.66), ...p(0.42, 0.3), ...p(0.62, 0.3));
      ctx.lineTo(...p(0.76, 0.3));
      ctx.stroke();
      ctx.beginPath();
      node(0.24, 0.66);
      node(0.76, 0.66);
      node(0.76, 0.3);
      ctx.fill();
      if (more) {
        ctx.lineWidth = more;
        ctx.stroke();
      }
    }
  }

  /** How thick a changed layer is by now, and how far it lifts what lies on it. */
  const thick = (change: number) => {
    const high = change > 0 ? Math.max(1, Math.round(layer * change)) : 0;
    return { high, lift: high && high + Math.round(gap * change) };
  };

  /** A database of three slabs. A branch carries its plate as a lid: its own database comes up from under it. */
  function drawTower(spot: Spot, { skin: from, to = from, k = [0, 0, 0], slip = 0, rise = 1, change = 0, lid }: Tower) {
    const [a, b] = corner(spot);
    const w = width();
    const step = slab + gap;
    const sunk = Math.round(3 * step * (1 - rise));
    const inset = Math.max(2, even(w * 0.22));
    const core = (z: number) => {
      const low = Math.max(0, z - gap);
      if (z > low) {
        box(a + inset, b + inset, low, w - 2 * inset, z - low, CORE);
      }
    };
    const { high, lift } = thick(change);
    const addChange = (z: number) => {
      if (high) {
        core(z);
        box(a, b, z, w, high, YELLOW);
      }
    };
    for (let i = 0; i < 3; i++) {
      let z = i * step - sunk;
      if (i === 2 && !lid) {
        addChange(z);
        z += lift;
      }
      const low = Math.max(0, z);
      const off = i === 1 ? even(slip * unit * SLIP) : 0;
      if (i) {
        core(z);
      }
      if (z + slab > 0) {
        box(a + off, b, low, w, z + slab - low, from, to, k[i]);
      }
    }
    if (lid) {
      let z = 3 * step - sunk;
      addChange(z);
      z += lift;
      core(z);
      box(a, b, z, w, plate, LID, lid.to, lid.k);
      const { edge } = lid;
      over.push(() => {
        if (edge) {
          edges([a, b], z, plate, edge.k, edge.colour, 2.5, edge.alpha);
        }
        sign([a, b], z + plate, lid.sign, mix(LID.faces[0], lid.to.faces[0], lid.k));
      });
    }
  }

  /** Puts a database on the page. It is drawn again only when it changed. */
  function putTower(spot: Spot, look: Tower) {
    const [x, y] = at(...corner(spot));
    fromX = x - width() - 2;
    fromY = y - tallest() - 2;
    const place = spot.join(",");
    const key = JSON.stringify(look);
    const known = towers.get(place) ?? { ctx: context(document.createElement("canvas")), key: "" };
    if (known.key !== key) {
      towers.set(place, known);
      known.key = key;
      ({ ctx } = known);
      ctx.canvas.width = columns * dot;
      ctx.canvas.height = rows * dot;
      ctx.translate(-fromX * dot, -fromY * dot);
      px.fill(0);
      over = [];
      drawTower(spot, look);
      small.putImageData(image, 0, 0);
      dots.globalCompositeOperation = "copy";
      dots.imageSmoothingEnabled = false;
      dots.drawImage(small.canvas, 0, 0, columns * dot, rows * dot);
      dots.globalCompositeOperation = "destination-in";
      dots.fillStyle = round ?? "#000";
      dots.fillRect(0, 0, columns * dot, rows * dot);
      ctx.drawImage(dots.canvas, fromX * dot, fromY * dot);
      for (const draw of over) {
        draw();
      }
      ctx = page;
    }
    page.drawImage(known.ctx.canvas, fromX * dot, fromY * dot);
  }

  /** The edges of a whole database, slab after slab. */
  function drawOutline(spot: Spot, k: number, colour: string, alpha: number, { slip = 0, change = 0, lid = false }: Outline) {
    const [a, b] = corner(spot);
    for (let i = 0; i < 3; i++) {
      const last = i === 2 && !lid;
      const off = i === 1 ? even(slip * unit * SLIP) : 0;
      const z = i * (slab + gap) + (last ? thick(change).lift : 0);
      edges([a + off, b], z, slab, clamp(k * 2 - i * 0.5), colour, 2, alpha, !last);
    }
  }

  const line = (way: readonly Spot[], to: number, colour: string, wide: number, alpha = 1) => {
    const length = way.slice(1).reduce((sum, [a, b], i) => sum + Math.abs(a - way[i][0]) + Math.abs(b - way[i][1]), 0);
    const now = clamp(to / length) * length;
    ask([way, now, colour, wide, alpha], () => drawLine(way, now, colour, wide, alpha));
  };
  const tower = (spot: Spot, look: Tower) => ask([spot, look], () => putTower(spot, look));
  const outline = (spot: Spot, k: number, colour: string, alpha: number, look: Outline = {}) =>
    ask([spot, k, colour, alpha, look], () => drawOutline(spot, k, colour, alpha, look));
  /** The edges of the changed layer that lies on `slabs` slabs. */
  const outlineChange = (spot: Spot, slabs: number, k: number, colour: string, alpha: number) =>
    ask([spot, slabs, k, colour, alpha], () => edges(corner(spot), slabs * (slab + gap), layer, k, colour, 2, alpha, true));

  /** Where a spot is on the page, `z` units above the floor, in css pixels inside the picture. */
  const place = ([a, b]: Spot, z = 0): Point => at(a * unit, b * unit, z * unit).map((v) => (v * dot) / dpr) as Point;

  return { layout, paintFloor, line, tower, outline, outlineChange, show, place };
}
