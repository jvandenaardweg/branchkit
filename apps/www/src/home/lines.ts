import { SOLID } from "./printer";
import type { Solid } from "./printer";
import { ratio } from "./scenes";

interface Dot {
  x: number;
  y: number;
  /** How far along the line, 0 to 1. */
  f: number;
}
export type Line = Dot[];

export function trace(d: string): Line {
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  const length = path.getTotalLength();
  const n = Math.max(2, Math.round(length / 5));
  return Array.from({ length: n + 1 }, (_, i) => {
    const p = path.getPointAtLength((length * i) / n);
    return { x: p.x, y: p.y, f: i / n };
  });
}

export function dotted(ctx: CanvasRenderingContext2D, line: Line, colour: string, size: number | ((f: number) => number)) {
  ctx.fillStyle = colour;
  ctx.beginPath();
  for (const dot of line) {
    const r = 0.72 * (typeof size === "number" ? size : size(dot.f));
    if (r > 0.2) {
      ctx.moveTo(dot.x + r, dot.y);
      ctx.arc(dot.x, dot.y, r, 0, Math.PI * 2);
    }
  }
  ctx.fill();
}

/** A bright head with a fading tail. */
export function comet(f: number, at: number) {
  const x = at - f;
  return x < 0 ? 0 : 3.7 * Math.exp(-x / 0.2) * Math.min(1, at * 6);
}

/** Where an element is inside a picture. */
export function boxIn(el: Element, host: HTMLElement) {
  const o = host.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const x = o.left + host.clientLeft;
  const y = o.top + host.clientTop;
  return {
    l: r.left - x,
    r: r.right - x,
    t: r.top - y,
    b: r.bottom - y,
    w: r.width,
    x: (r.left + r.right) / 2 - x,
    y: (r.top + r.bottom) / 2 - y,
  };
}

export function solidIn(el: Element, host: HTMLElement): Solid {
  const b = boxIn(el, host);
  return { x: b.x, y: b.t + (SOLID.k * b.w) / 2, r: b.w / 2 };
}

/** The point just above the back edge of a lid; `u` runs from -1 on the left to 1 on the right. */
export const lid = (s: Solid, u: number) => ({ x: s.x + u * s.r, y: s.y - SOLID.k * s.r * Math.sqrt(1 - u * u) - 9 });

export function sheet(canvas: HTMLCanvasElement, w: number, h: number) {
  const dpr = ratio();
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("no canvas");
  }
  return {
    ctx,
    clear() {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
    },
  };
}
