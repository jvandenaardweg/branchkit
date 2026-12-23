import { startCopy } from "./copy";
import { startHero } from "./hero-picture";
import { startAgents, startClose, startComparison } from "./pictures";
import { startPromote } from "./promote";
import { $, $$, attempt, createStage } from "./scenes";
import type { Stage } from "./scenes";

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

function startPause({ reduced, signal, wake }: Stage) {
  const root = document.documentElement;
  const buttons = $$("[data-motion]");
  for (const button of buttons) {
    button.style.display = reduced ? "none" : "";
    button.addEventListener(
      "click",
      () => {
        const paused = root.classList.toggle("paused");
        for (const other of buttons) {
          other.setAttribute("aria-label", paused ? "Play motion" : "Pause motion");
        }
        wake();
      },
      { signal }
    );
  }
  signal.addEventListener("abort", () => root.classList.remove("paused"));
}

/** Brings the static page to life. Returns how to stop it. */
export function startHome() {
  const controller = new AbortController();
  const stage = createStage(controller.signal);
  let makeRoom: ReturnType<typeof startHero> = () => {};
  attempt("hero", () => {
    makeRoom = startHero(stage);
  });
  attempt("close", () => startClose(stage));
  attempt("comparison", () => startComparison(stage));
  attempt("promote", () => startPromote(stage));
  attempt("agents", () => startAgents(stage));
  attempt("copy", () => startCopy(stage, (el) => makeRoom(el)));
  attempt("header", () => startHeader(stage));
  attempt("pause", () => startPause(stage));
  return () => controller.abort();
}
