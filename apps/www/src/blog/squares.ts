/** The green squares of the share images (scripts/article-images.mjs), which pile up in the corner of a card. */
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

/** From the middle of one square to the next. */
const STEP = 12;
const GREENS = ["#2fbf7d", "#17a567", "#0a8f55", "#3fd693"];
const BRIGHT = "#7ff0bb";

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

interface Pile {
  /** Every article has its own squares, which stay the same: its slug decides. */
  slug: string;
  width: number;
  height: number;
  /** Along the whole bottom of a card, instead of in its corner. */
  low: boolean;
  /** The texts and buttons of the card. No square comes close to one. */
  texts: Box[];
}

export function squaresOf({ slug, width, height, low, texts }: Pile): Square[] {
  const seed = new TextEncoder().encode(slug).reduce((sum, byte) => (sum * 31 + byte) % 1_000_003, 7) + 11;
  const random = numbers(seed);
  const wave = seed % 7;
  /** Where the pile starts, from the top. Above it are only loose squares. */
  const top = (x: number) => {
    const right = smooth((x / width - 0.08) / 0.92);
    return low
      ? height * (0.6 - 0.5 * right) - 7 * Math.sin(x / 37 + wave)
      : height * (1 - 0.86 * right ** 1.25 - 0.07 * Math.sin(x / 61 + wave) - 0.05 * Math.sin(x / 27 + wave * 2)) + 16;
  };
  const squares: Square[] = [];
  // The grid starts in the corner, so the squares there are whole. At the top none is cut off either.
  for (let y = height - STEP / 2; y >= STEP / 2; y -= STEP) {
    for (let x = width - STEP / 2; x > -STEP / 2; x -= STEP) {
      const [chance, extra, bright, green] = [random(), random(), random(), random()];
      const below = y - top(x);
      const depth = clamp(below / 190 + 0.12);
      const space = gap(texts, x, y);
      const share = below < 0 ? Math.exp(below / 45) * 0.55 : 0.55 + depth * 0.45;
      if (space >= STEP && chance < share * smooth((space - 6) / 46)) {
        squares.push({
          x,
          y,
          size: Math.min(STEP, 2.6 + clamp(depth * 1.1 + extra * 0.25) * 7.3),
          color: bright < 0.07 ? BRIGHT : GREENS[Math.floor(green * GREENS.length)],
          alpha: 0.35 + 0.55 * clamp(depth + 0.2),
          // From the corner to the left and up.
          at: clamp((1 - x / width) * 0.55 + (1 - y / height) * 0.6) * 0.8 + extra * 0.2,
        });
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
