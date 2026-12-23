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
  const watcher = new IntersectionObserver(([entry]) => bar.classList.toggle("at-top", entry.intersectionRatio >= 0.5), {
    rootMargin: "-64px 0px 0px",
    threshold: 0.5,
  });
  watcher.observe($(".duo"));
  signal.addEventListener("abort", () => {
    clearTimeout(ready);
    watcher.disconnect();
  });
}

/** Something starts once its top is a little way up the screen, so nobody stops at a picture that is in view but empty. */
const IN_VIEW = { rootMargin: "-20% 0px -12%" };

/** Every picture plays once. home.css has the motion. */
export function startPictures({ reduced, signal }: Stage) {
  if (reduced) {
    return;
  }
  const watcher = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) {
        target.classList.add("in");
        watcher.unobserve(target);
      }
    }
  }, IN_VIEW);
  document.documentElement.classList.add("plays");
  for (const picture of $$(".pic:not(.in), .term")) {
    watcher.observe(picture);
  }
  signal.addEventListener("abort", () => watcher.disconnect());
}

/** The demo goes through its three moments once, until the visitor picks one. The green edge of a moment is its clock. */
function startDemo({ reduced, signal }: Stage) {
  const demo = $("#demo");
  const shots = $$(".shot", demo);
  const moments = $$(".moment", demo);
  const terminal = $(".panel", demo);
  const show = (picked: number) => {
    for (const [i, moment] of moments.entries()) {
      moment.setAttribute("aria-pressed", String(i === picked));
      shots[i].classList.toggle("on", i === picked);
    }
  };
  for (const [i, moment] of moments.entries()) {
    const pick = () => {
      demo.classList.add("in");
      demo.classList.remove("auto");
      show(i);
      // On a phone it is above the moments, and often off the screen.
      terminal.scrollIntoView({ block: "nearest" });
    };
    moment.addEventListener("click", pick, { signal });
  }
  if (reduced) {
    return;
  }
  demo.addEventListener(
    "animationend",
    ({ animationName, target }) => {
      if (animationName !== "edge") {
        return;
      }
      const next = moments.indexOf(target as HTMLElement) + 1;
      if (next === moments.length) {
        demo.classList.remove("auto");
      }
      show(next % moments.length);
    },
    { signal }
  );
  const watcher = new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) {
      demo.classList.add("in", "auto");
      watcher.disconnect();
    }
  }, IN_VIEW);
  watcher.observe(demo);
  signal.addEventListener("abort", () => watcher.disconnect());
}

const TURN_MS = 2400;

/** The agents take turns in the picture of the question, until the visitor pauses them. */
function startTurns({ reduced, signal }: Stage) {
  const box = $("#question");
  const button = $(".motion", box);
  if (reduced) {
    button.hidden = true;
    return;
  }
  const pictures = $$(".pic", box).map((picture) => $$(".turn", picture));
  let turn = 0;
  let seen = false;
  const watcher = new IntersectionObserver(([entry]) => {
    seen = entry.isIntersecting;
  });
  watcher.observe(box);
  const timer = setInterval(() => {
    if (!seen || document.hidden || box.classList.contains("paused")) {
      return;
    }
    turn = (turn + 1) % pictures[0].length;
    for (const agents of pictures) {
      for (const [i, agent] of agents.entries()) {
        agent.classList.toggle("on", i === turn);
      }
    }
  }, TURN_MS);
  button.addEventListener(
    "click",
    () => button.setAttribute("aria-label", box.classList.toggle("paused") ? "Play motion" : "Pause motion"),
    { signal }
  );
  signal.addEventListener("abort", () => {
    clearInterval(timer);
    watcher.disconnect();
  });
}

/** Brings the static page to life. Returns how to stop it. */
export function startHome() {
  const controller = new AbortController();
  const stage = { reduced: matchMedia("(prefers-reduced-motion: reduce)").matches, signal: controller.signal };
  attempt("pictures", () => startPictures(stage));
  attempt("demo", () => startDemo(stage));
  attempt("turns", () => startTurns(stage));
  attempt("copy", () => startCopy(stage));
  attempt("header", () => startHeader(stage));
  return () => controller.abort();
}
