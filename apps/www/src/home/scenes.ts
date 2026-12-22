/** Moves one picture. `clock` counts the seconds it has been on screen. */
export interface Scene {
  clock: number;
  draw: (clock: number) => void;
}

export interface Stage {
  /** The visitor asked for less motion: every picture is drawn once, in its end state. */
  reduced: boolean;
  /** Aborts when the page goes away. */
  signal: AbortSignal;
  isPaused: () => boolean;
  /** Restarts the clock after something changed that it may have stopped for. */
  wake: () => void;
  addScene: (el: HTMLElement, start: number, layout: () => void, draw: (clock: number) => void) => Scene;
}

export const $ = <T extends Element = HTMLElement>(query: string, el: ParentNode = document): T => {
  const found = el.querySelector<T>(query);
  if (!found) {
    throw new Error(`${query} is missing`);
  }
  return found;
};
export const $$ = <T extends Element = HTMLElement>(query: string, el: ParentNode = document): T[] => [...el.querySelectorAll<T>(query)];

export const clamp = (x: number) => Math.min(1, Math.max(0, x));
export const ease = (value: number) => {
  const x = clamp(value);
  return x * x * (3 - 2 * x);
};
export const ratio = () => Math.min(3, devicePixelRatio || 1);

/** The pictures are decoration: one that fails must not take the copy buttons down with it. */
export function attempt(label: string, fn: () => void) {
  try {
    fn();
  } catch (error) {
    console.warn(`Branchkit page: ${label} skipped.`, error);
  }
}

/** One clock for every picture. Nothing runs offscreen, in a hidden tab, when paused or with reduced motion. */
export function createStage(signal: AbortSignal): Stage {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const scenes: (Scene & { el: HTMLElement; seen: boolean })[] = [];
  let last = 0;
  let running = false;

  const isPaused = () => document.documentElement.classList.contains("paused");
  const stopped = () => signal.aborted || document.hidden || isPaused();
  const tick = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000 || 0);
    last = now;
    let active = false;
    for (const scene of scenes) {
      if (scene.seen && !signal.aborted) {
        active = true;
        scene.clock += dt;
        attempt("frame", () => scene.draw(scene.clock));
      }
    }
    running = active && !stopped();
    if (running) {
      requestAnimationFrame(tick);
    }
  };
  const wake = () => {
    if (running || reduced || stopped()) {
      return;
    }
    running = true;
    last = performance.now();
    requestAnimationFrame(tick);
  };
  document.addEventListener("visibilitychange", wake, { signal });

  const watcher = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const scene = scenes.find((s) => s.el === entry.target);
        if (scene) {
          scene.seen = entry.isIntersecting;
        }
      }
      wake();
    },
    { rootMargin: "40px" }
  );
  signal.addEventListener("abort", () => watcher.disconnect());

  /* A scene lays itself out on every size change and always draws a full frame, so nothing is blank before it is seen. */
  const addScene: Stage["addScene"] = (el, start, layout, draw) => {
    const scene = { el, clock: start, seen: false, draw };
    const fit = () => {
      if (el.clientWidth && !signal.aborted) {
        layout();
        draw(scene.clock);
      }
    };
    fit();
    let wait = 0;
    const resized = new ResizeObserver(() => {
      clearTimeout(wait);
      wait = window.setTimeout(() => attempt("resize", fit), 60);
    });
    resized.observe(el);
    signal.addEventListener("abort", () => resized.disconnect());
    document.fonts.ready.then(() => attempt("fonts", fit));
    scenes.push(scene);
    if (!reduced) {
      watcher.observe(el);
    }
    return scene;
  };

  return { reduced, signal, isPaused, wake, addScene };
}
