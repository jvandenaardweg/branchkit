import { useEffect, useRef } from "react";

import { $$ } from "../home/stage";
import { paint, squaresOf } from "./squares";
import type { Box, Square } from "./squares";

/** How long it takes until all squares are there, in milliseconds. */
const TAKES = 1100;

/** Every line of text in the card, and its button. */
function textsOf(card: HTMLElement): Box[] {
  const range = document.createRange();
  return $$(":is(h2, h3, p, .btn)", card).flatMap((part) => {
    if (part.matches(".btn")) {
      return [part.getBoundingClientRect()];
    }
    range.selectNodeContents(part);
    return [...range.getClientRects()];
  });
}

/** Draws the squares behind the text of a card. They come in once, when the card comes into view. */
function start(canvas: HTMLCanvasElement, slug: string) {
  const context = canvas.getContext("2d");
  // Some browsers don't let a page draw, against tracking. The card is complete without the squares.
  if (!context) {
    return;
  }
  let squares: Square[] = [];
  // For visitors who asked for less motion, they are there at once.
  let time = matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 0;
  let frame = 0;
  const draw = () => {
    context.clearRect(0, 0, canvas.width, canvas.height);
    paint(context, squares, time);
  };
  const measure = () => {
    const { left, top, width, height } = canvas.getBoundingClientRect();
    const texts = textsOf(canvas.parentElement as HTMLElement).map((box) => ({
      left: box.left - left,
      top: box.top - top,
      right: box.right - left,
      bottom: box.bottom - top,
    }));
    // The stylesheet puts them in a row of their own on phones.
    const low = getComputedStyle(canvas).getPropertyValue("--low") !== "";
    squares = squaresOf({ slug, width, height, low, texts });
    canvas.width = Math.round(width * devicePixelRatio);
    canvas.height = Math.round(height * devicePixelRatio);
    context.scale(devicePixelRatio, devicePixelRatio);
    draw();
  };
  const play = (began: number) => {
    const next = (now: number) => {
      time = Math.min(1, Math.max(0, (now - began) / TAKES));
      draw();
      if (time < 1) {
        frame = requestAnimationFrame(next);
      }
    };
    frame = requestAnimationFrame(next);
  };
  const sizes = new ResizeObserver(measure);
  sizes.observe(canvas);
  document.fonts.ready.then(measure);
  const views = new IntersectionObserver(
    (entries) => {
      if (entries.some(({ isIntersecting }) => isIntersecting)) {
        views.disconnect();
        play(performance.now());
      }
    },
    { threshold: 0.2 }
  );
  if (time === 0) {
    views.observe(canvas);
  }
  return () => {
    cancelAnimationFrame(frame);
    sizes.disconnect();
    views.disconnect();
  };
}

/** Green squares in the corner of a card, other ones for every article. */
export function CardSquares({ slug }: { slug: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => start(canvas.current as HTMLCanvasElement, slug), [slug]);
  return <canvas ref={canvas} aria-hidden="true" />;
}
