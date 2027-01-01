import { useEffect, useRef } from "react";

import { $, $$, attempt } from "../home/stage";
import { paint, squaresAround, squaresOf } from "./squares";
import type { AroundPile, Box, Pile, Square } from "./squares";

/** How long it takes until all squares are there, in milliseconds. */
const TAKES = 1100;

/** Every line of text in the same place, and the button. */
function textsOf(place: HTMLElement): Box[] {
  const range = document.createRange();

  return $$(":is(h1, h2, h3, p, .btn)", place).flatMap((part) => {
    if (part.matches(".btn")) {
      return [part.getBoundingClientRect()];
    }

    range.selectNodeContents(part);

    return [...range.getClientRects()];
  });
}

/** The squares for a canvas as large as it is now. */
function squaresFor(canvas: HTMLCanvasElement, slug?: string) {
  const { left, top, width, height } = canvas.getBoundingClientRect();
  const place = canvas.parentElement as HTMLElement;
  const inCanvas = (box: Box) => ({ left: box.left - left, top: box.top - top, right: box.right - left, bottom: box.bottom - top });
  // Some older browsers keep the space after the colon.
  const pile = getComputedStyle(canvas).getPropertyValue("--pile").trim();

  if (slug === undefined) {
    const [photo, below] = [".author", ".person"].map((part) => inCanvas($(part, place).getBoundingClientRect()));

    return squaresAround({ pile: pile as AroundPile, width, photo, line: below.top });
  }

  return squaresOf({ slug, pile: pile as Pile, width, height, texts: textsOf(place).map(inCanvas) });
}

/** How long the line takes to come back after the last square, in pixels. */
const FADES = 60;

/** The squares on the author's page become the line that the photo lies on. So it is hidden behind them, as far as they are there. */
function hideLine(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D, squares: Square[], time: number) {
  const place = canvas.parentElement as HTMLElement;
  const { left, top } = canvas.getBoundingClientRect();
  const from = $(".author", place).getBoundingClientRect().right - left;
  const last = squares.reduce((most, { x, size }) => Math.max(most, x + size), from);
  const to = from + (last - from) * time;
  const ground = getComputedStyle(canvas).getPropertyValue("--ground").trim();
  const fade = context.createLinearGradient(to, 0, to + FADES, 0);

  fade.addColorStop(0, ground);
  fade.addColorStop(1, `${ground}00`);
  context.globalAlpha = Math.min(1, time * 5);
  context.fillStyle = fade;
  context.fillRect(from, $(".person", place).getBoundingClientRect().top - top, to + FADES - from, 1);
}

/** Draws the squares. They come in once, when the canvas comes into view. */
function start(canvas: HTMLCanvasElement, slug?: string) {
  const context = canvas.getContext("2d");

  // Some browsers don't let a page draw, against tracking. The page is complete without the squares.
  if (!context) {
    return;
  }

  let squares: Square[] = [];
  // For visitors who asked for less motion, they are there at once.
  let time = matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 0;
  let frame = 0;

  const draw = () => {
    context.clearRect(0, 0, canvas.width, canvas.height);

    if (slug === undefined && time > 0) {
      hideLine(canvas, context, squares, time);
    }

    paint(context, squares, time);
  };

  const measure = () => {
    const { width, height } = canvas.getBoundingClientRect();

    squares = squaresFor(canvas, slug);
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

  const views = new IntersectionObserver(
    (entries) => {
      if (!entries.some(({ isIntersecting }) => isIntersecting)) {
        return;
      }

      views.disconnect();
      play(performance.now());
    },
    { threshold: 0.2 }
  );

  const sizes = new ResizeObserver(measure);

  sizes.observe(canvas);
  // The text can move while the canvas keeps its size.
  sizes.observe(canvas.parentElement as HTMLElement);
  void document.fonts.ready.then(() => canvas.isConnected && measure());

  if (time === 0) {
    views.observe(canvas);
  }

  return () => {
    cancelAnimationFrame(frame);
    sizes.disconnect();
    views.disconnect();
  };
}

/**
 * Green squares in the corner of a card, here and on the homepage, and at the top of an article or a page of the docs, behind the text.
 * Every one has its own.
 * Without a slug they come off the photo of the author and become the line behind it, on the author's page.
 */
export function GreenSquares({ slug }: { slug?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => attempt("squares", () => start(canvas.current as HTMLCanvasElement, slug)), [slug]);

  return <canvas ref={canvas} aria-hidden="true" />;
}
