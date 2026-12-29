/** The squares that pile up in a corner, on the pages and on the share images (scripts/article-images.mjs). */
export interface Square {
  x: number;
  y: number;
  size: number;
  color: string;
  alpha: number;
  /** When it comes in, from 0 to 1. */
  at: number;
}
export type Box = Pick<DOMRect, "left" | "top" | "right" | "bottom">;

const GREENS = ["#2fbf7d", "#17a567", "#0a8f55", "#3fd693"];
const BRIGHT = "#7ff0bb";
const GRAY = "#8b8a82";

/** `few`: one in fourteen squares has that color. */
const COLORS = {
  green: { most: GREENS, few: BRIGHT, strength: 1 },
  /** For the docs, so that they look like the blog without passing for it. */
  gray: { most: [GRAY, "#6d6d67", "#55554f", "#a3a29a"], few: "#d6d5cc", strength: 0.8 },
};

export type Color = keyof typeof COLORS;

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const smooth = (value: number) => clamp(value) ** 2 * (3 - 2 * clamp(value));

/** The same numbers every time for the same seed. */
function numbers(seed: number) {
  let last = seed;

  return () => {
    last = (last * 16_807) % 2_147_483_647;

    return last / 2_147_483_647;
  };
}

/** How far it is from a point to the closest box. */
const gap = (boxes: Box[], x: number, y: number) =>
  Math.min(...boxes.map(({ left, top, right, bottom }) => Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom))));

interface Shape {
  /** From the middle of one square to the next. */
  step: number;
  /** Where the pile starts, from the top. Above it are only loose squares. */
  top: (x: number, width: number, height: number, wave: number) => number;
  /** How far into the pile the squares get their full size and color. */
  deep: number;
  /** How far above the pile there are loose squares. */
  loose: number;
  /** For a small place: how strong the colors are, and how much of the usual distance to the texts they keep. Both from 0 to 1. */
  strength?: number;
  near?: number;
  /** Also a few small gray squares behind it, up to the top. */
  gray?: boolean;
}

/** `high` and `wide` say how much of the place the corner takes, from 0 to 1. */
const opening = (high: number, wide: number, shape: Pick<Shape, "step" | "deep" | "loose">): Shape => ({
  ...shape,
  gray: true,
  top: (x, width, height, wave) =>
    height *
      (1 - high * smooth((x / width - 1 + wide) / wide) ** 1.3 - 0.054 * Math.sin(x / 95 + wave) - 0.032 * Math.sin(x / 41 + wave + 1)) +
    10,
});

const cardRise = (x: number, width: number) => smooth((x / width - 0.08) / 0.92);

/** The stylesheet picks one of these with `--pile`, because it depends on the place and the size of the screen. `image` is for the script. */
const SHAPES = {
  card: {
    step: 12,
    deep: 190,
    loose: 45,
    top: (x, width, height, wave) =>
      height * (1 - 0.86 * cardRise(x, width) ** 1.25 - 0.07 * Math.sin(x / 61 + wave) - 0.05 * Math.sin(x / 27 + wave * 2)) + 16,
  },
  /** On phones a card has them in a row along its bottom. */
  "card-row": {
    step: 12,
    deep: 190,
    loose: 45,
    top: (x, width, height, wave) => height * (0.6 - 0.5 * cardRise(x, width)) - 7 * Math.sin(x / 37 + wave),
  },
  /** The low cards on the homepage: smaller squares, fewer and less bright. */
  "card-low": {
    step: 8,
    deep: 100,
    loose: 12,
    strength: 0.65,
    near: 0.75,
    top: (x, width, height, wave) => height * (1.08 - 0.62 * cardRise(x, width) ** 1.5 - 0.06 * Math.sin(x / 31 + wave)),
  },
  /** The top of an article. */
  opening: opening(0.62, 0.36, { step: 14, deep: 190, loose: 34 }),
  "opening-small": opening(0.26, 0.62, { step: 12, deep: 95, loose: 26 }),
  /** The share images. They are higher than the top of an article, so the pile gets solid more slowly. */
  image: opening(0.62, 0.4, { step: 14, deep: 320, loose: 50 }),
} satisfies Record<string, Shape>;

export type Pile = keyof typeof SHAPES;

interface Place {
  /** Every page has its own squares, which stay the same: the slug of an article or the path of a page decides. */
  slug: string;
  color?: Color;
  pile: Pile;
  width: number;
  height: number;
  /** The texts and buttons there. No square comes close to one. */
  texts: Box[];
}

export function squaresOf({ slug, color = "green", pile, width, height, texts }: Place): Square[] {
  const { step, top, deep, loose, gray, strength = 1, near = 1 }: Shape = SHAPES[pile];
  const { most, few, strength: bold } = COLORS[color];
  const seed = new TextEncoder().encode(slug).reduce((sum, byte) => (sum * 31 + byte) % 1_000_003, 7) + 11;
  const random = numbers(seed);
  // The grid starts in the corner, so the squares there are whole. At the top none is cut off either.
  const columns = Array.from({ length: Math.ceil(width / step) }, (_, i) => width - step / 2 - i * step);
  const rows = Array.from({ length: Math.floor(height / step) }, (_, i) => height - step / 2 - i * step);
  const squares: Square[] = [];

  if (gray) {
    // Some rows and columns have more of them than others.
    const [inColumn, inRow] = [columns.map(random), rows.map(random)];

    for (const [i, y] of rows.entries()) {
      for (const [j, x] of columns.entries()) {
        const [chance, extra] = [random(), random()];
        const alpha = 0.21 * smooth((x / width - 0.55) / 0.4) * (0.25 + extra * 0.75);

        if (alpha > 0 && chance < 0.1 + inColumn[j] * inRow[i] * 0.5 && gap(texts, x, y) > 7) {
          squares.push({ x, y, size: (4.5 * step) / 14, color: GRAY, alpha, at: extra * 0.6 });
        }
      }
    }
  }

  for (const y of rows) {
    for (const x of columns) {
      const [chance, extra, bright, pick] = [random(), random(), random(), random()];
      const below = y - top(x, width, height, seed % 7);
      const depth = clamp(below / deep + 0.12);
      const space = gap(texts, x, y);
      const share = below < 0 ? Math.exp(below / loose) * 0.55 : 0.55 + depth * 0.45;

      if (space >= 12 * near && chance < share * smooth((space - 6 * near) / (46 * near))) {
        squares.push({
          x,
          y,
          size: Math.min(step, ((3 + clamp(depth * 1.1 + extra * 0.25) * 8.5) * step) / 14),
          color: bright < 0.07 ? few : most[Math.floor(pick * most.length)],
          alpha: (0.35 + 0.55 * clamp(depth + 0.2)) * strength * bold,
          // From the corner to the left and up.
          at: clamp((1 - x / width) * 0.55 + (1 - y / height) * 0.6) * 0.8 + extra * 0.2,
        });
      }
    }
  }

  return squares;
}

/** How they come off a photo: to the right, a little up, and fewer and smaller further away. The stylesheet picks one with `--pile`. */
const AROUND = {
  photo: { step: 14, reach: 390, rise: 45, share: 0.88, seed: 3 },
  "photo-small": { step: 12, reach: 290, rise: 34, share: 0.98, seed: 44 },
};

export type AroundPile = keyof typeof AROUND;
interface AroundPlace {
  pile: AroundPile;
  width: number;
  /** The photo is round. */
  photo: Box;
  /** The top of the line that the photo lies on, which is one pixel high. No square is on it. */
  line: number;
}

/** The squares at the top of the author's page. The photo decides where they are, so they are the same on every wider screen. */
export function squaresAround({ pile, width, photo, line }: AroundPlace): Square[] {
  const { step, reach, rise, share, seed } = AROUND[pile];
  const random = numbers(seed);
  const radius = (photo.right - photo.left) / 2;
  const middle = { x: photo.left + radius, y: photo.top + radius };
  const start = Math.round(middle.x + radius * 0.4);
  const end = Math.min(reach, width - start - 10);
  const squares: Square[] = [];

  for (let row = -16; row < 9; row++) {
    const y = line + (row < 0 ? 0 : 1) + (row + 0.5) * step;

    for (let column = 0; column < Math.floor(reach / step); column++) {
      const [chance, extra, bright, green] = [random(), random(), random(), random()];
      const right = (column + 0.5) * step;
      const far = right / end;
      const off = Math.abs(y - middle.y + rise * far ** 1.25) / (radius * (1.06 + 0.25 * far));

      if (far < 1 && off < 1 && y < photo.bottom - 12) {
        const near = (1 - far) ** 1.25 * (1 - off ** 4);
        // An even number of pixels around a whole one, so its edges are sharp.
        const size = Math.max(4, Math.min(step - 2, 2 * Math.round(((1.5 + near * 11 + extra * 2) * step) / 28)));
        const space = Math.hypot(Math.max(0, start + right - middle.x - size / 2), Math.max(0, Math.abs(y - middle.y) - size / 2)) - radius;

        if (space >= 10 && chance < share * near ** 0.95) {
          squares.push({
            x: start + right,
            y,
            size,
            color: bright < 0.08 ? BRIGHT : GREENS[Math.floor(green * GREENS.length)],
            alpha: 0.3 + 0.65 * near,
            // From the photo to the right.
            at: far * 0.8 + extra * 0.2,
          });
        }
      }
    }
  }

  return squares;
}

/** `time` goes from 0, nothing, to 1, all of them. */
export function paint(context: CanvasRenderingContext2D, squares: Square[], time: number) {
  for (const { x, y, size, color, alpha, at } of squares) {
    const now = size * smooth((time * 1.35 - at) / 0.35);

    context.globalAlpha = alpha;
    context.fillStyle = color;
    context.fillRect(x - now / 2, y - now / 2, now, now);
  }
}
