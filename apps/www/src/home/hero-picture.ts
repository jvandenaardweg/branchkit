import { printer } from "./printer";
import { $, clamp, ease, ratio } from "./scenes";
import type { Stage } from "./scenes";

/**
 * The picture under the title: one large database behind the horizon, and its copy sliding
 * out from behind it. Returns `makeRoom`, which lowers the picture while `el` is open above it.
 */
export function startHero({ reduced, isPaused, wake, addScene }: Stage) {
  const canvas = $<HTMLCanvasElement>("#hero-art");
  const box = $(".hero");
  const pause = $(".motion", box);
  const art = printer(canvas);
  const shape = { k: 0.21, tier: 0.19, gap: 0.034 };
  let r = 0;
  let off = 0;
  let top = 0;
  let sink = 0;
  let want = 0;
  let before = 0;

  const scene = addScene(
    box,
    reduced ? 9 : 0,
    () => {
      const w = box.clientWidth;
      const h = box.clientHeight;
      const x = w / 2;
      const under = $(".hero-in", box).getBoundingClientRect().bottom - box.getBoundingClientRect().top;
      r = Math.min(372, w * (w > 600 ? 0.27 : 0.335));
      off = r * (w > 600 ? 0.68 : 0.46);
      top = Math.max(under + 44, h - r * (w > 600 ? 0.8 : 1.2));
      const y = top + r * shape.k;
      const low = h + 9;
      art.layout(
        w,
        h,
        ratio(),
        [
          { x: x + off, y, r, low, span: [x - r, x + off + r] },
          { x: x - off, y: y + r * 0.13, r, low, span: [x - off - r, x + r] },
        ],
        w > 900 ? 6.6 : w > 560 ? 5.8 : 5,
        shape,
        0
      );
      pause.style.top = w < 600 ? `${top - 45}px` : "";
      pause.style.bottom = w < 600 ? "auto" : "";
    },
    (t) => {
      const back = 1 - ease((t - 1.3) / 1.5);
      const dt = Math.min(0.05, Math.abs(t - before));
      sink = reduced || isPaused() ? want : sink + (want - sink) * (1 - Math.exp(-dt * 11));
      before = t;
      art.draw({
        pair: true,
        move: [
          [-off * back, r * 0.13 * back],
          [off * back, 0],
        ],
        drop: 70 * (1 - clamp(t / 1.3)) ** 3 + sink,
        sweep: [t > 1.5 && t < 3.6 ? (t - 1.5) / 1.5 - 0.1 : -9, -9, -9],
        angle: -0.15 + 0.95 * Math.sin(t * 0.24 - 0.75),
      });
    }
  );

  return (el: HTMLElement | null) => {
    want = el ? Math.max(0, el.getBoundingClientRect().bottom - box.getBoundingClientRect().top + 26 - top) : 0;
    scene.draw(scene.clock);
    wake();
  };
}
