import { startCopy } from "./copy";
import { $, $$, attempt } from "./stage";
import type { Stage } from "./stage";

/** The top bar offers the prompt once the hero's own buttons have scrolled away. */
function startHeader({ signal }: Stage) {
  const bar = $(".top");
  const button = $(".btn", bar);
  const measure = () => bar.style.setProperty("--away", button.offsetWidth ? `${button.offsetWidth + 8}px` : "0px");
  measure();
  const ready = setTimeout(() => bar.classList.add("ready"), 600);
  window.addEventListener("resize", measure, { signal });
  document.fonts.ready.then(measure);
  const watcher = new IntersectionObserver(
    // The browser can tell more than one change at a time: the last one is how it is now.
    (entries) => bar.classList.toggle("at-top", entries[entries.length - 1].intersectionRatio >= 0.5),
    { rootMargin: "-64px 0px 0px", threshold: 0.5 }
  );
  watcher.observe($(".duo"));
  signal.addEventListener("abort", () => {
    clearTimeout(ready);
    watcher.disconnect();
  });
}

/** Something starts once a part of it is a little way up the screen, so nobody misses the start. */
const IN_VIEW = { rootMargin: "-20% 0px -12%", threshold: 0.2 };
const isInView = (entry: IntersectionObserverEntry) => entry.intersectionRatio >= IN_VIEW.threshold;

/** Every picture plays once. home.css has the motion. */
export function startPictures({ reduced, signal }: Stage) {
  if (reduced) {
    return;
  }
  const watcher = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (isInView(entry)) {
        entry.target.classList.add("in");
        entry.target.classList.remove("waits");
        watcher.unobserve(entry.target);
      }
    }
  }, IN_VIEW);
  document.documentElement.classList.add("plays");
  for (const picture of $$(".pic, .term")) {
    watcher.observe(picture);
  }
  // Another answer to the agent's question: its pictures play again, and the lines don't wait for the question. The library has no question.
  const agents = document.querySelector("#agents");
  agents?.addEventListener(
    "change",
    () => {
      agents.classList.add("answered");
      for (const picture of $$(".pic", agents)) {
        picture.classList.remove("in");
        watcher.observe(picture);
      }
    },
    { signal }
  );
  signal.addEventListener("abort", () => watcher.disconnect());
}

/** The demo goes through its steps once, until the visitor picks one. The green edge of a step is its clock, so pausing the motion pauses all of it. */
function startDemo({ reduced, signal }: Stage) {
  const demo = $("#demo");
  const shots = $$(".shot", demo);
  const moments = $$(".moment", demo);
  const terminal = $(".window", demo);
  const hold = $(".hold", demo);
  const pause = (paused: boolean) => {
    demo.classList.toggle("paused", paused);
    hold.setAttribute("aria-label", paused ? "Play" : "Pause");
  };
  const watcher = new IntersectionObserver((entries) => {
    // Not only the first one: right after the page opened, the next one can come along with it.
    if (entries.some(isInView)) {
      demo.classList.add("in", "auto");
      watcher.disconnect();
    }
  }, IN_VIEW);
  const show = (picked: number) => {
    pause(false);
    for (const [i, moment] of moments.entries()) {
      moment.setAttribute("aria-pressed", String(i === picked));
      shots[i].classList.toggle("on", i === picked);
    }
  };
  for (const [i, moment] of moments.entries()) {
    const pick = () => {
      // Picked before the steps started by themselves: then they don't any more.
      watcher.disconnect();
      demo.classList.add("in");
      demo.classList.remove("auto");
      // The same step again plays it again.
      shots[i].classList.remove("on");
      void demo.offsetWidth;
      show(i);
      // On a phone it is above the steps, and often off the screen.
      terminal.scrollIntoView({ block: "nearest" });
    };
    moment.addEventListener("click", pick, { signal });
  }
  if (reduced) {
    return;
  }
  hold.addEventListener("click", () => pause(!demo.classList.contains("paused")), { signal });
  demo.addEventListener(
    "animationend",
    ({ animationName, target }) => {
      if (animationName !== "edge") {
        return;
      }
      const next = moments.indexOf(target as HTMLElement) + 1;
      if (next < moments.length) {
        show(next);
      } else {
        // The pause button goes away. Whoever used it with the keyboard goes on from the last step.
        if (document.activeElement === hold) {
          moments[next - 1].focus({ preventScroll: true });
        }
        demo.classList.remove("auto");
      }
    },
    { signal }
  );
  watcher.observe(demo);
  signal.addEventListener("abort", () => watcher.disconnect());
}

/** Brings the static page to life. Returns how to stop it. */
export function startHome() {
  const controller = new AbortController();
  const stage = { reduced: matchMedia("(prefers-reduced-motion: reduce)").matches, signal: controller.signal };
  attempt("pictures", () => startPictures(stage));
  attempt("demo", () => startDemo(stage));
  attempt("copy", () => startCopy(stage));
  attempt("header", () => startHeader(stage));
  return () => controller.abort();
}
