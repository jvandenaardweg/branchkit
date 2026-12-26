import { copyText, startCopy } from "../home/copy";
import { $, $$, attempt } from "../home/stage";
import type { Stage } from "../home/stage";
import { startPictures } from "../home/start";

/**
 * The button on a block of commands copies it as it is written, without the line breaks that a narrow screen adds. The link at a
 * heading also copies its own address.
 */
function startCodeCopy({ signal }: Stage) {
  const live = $("#live");
  for (const button of $$(".prose :is(.copy, .to-here)")) {
    let timer = 0;
    button.addEventListener(
      "click",
      async () => {
        const text = button instanceof HTMLAnchorElement ? button.href : $("code", button.parentElement as HTMLElement).textContent;
        const ok = await copyText(text);
        button.classList.toggle("copied", ok);
        live.textContent = "";
        // A screen reader only says what changes.
        setTimeout(() => {
          live.textContent = ok ? "Copied." : "Copying did not work. Select the text and copy it.";
        }, 60);
        clearTimeout(timer);
        timer = window.setTimeout(() => button.classList.remove("copied"), 2000);
      },
      { signal }
    );
  }
}

/** A figure that has not played yet is gray. On paper it has its colors. */
function startPrint({ signal }: Stage) {
  const finish = () => {
    for (const picture of $$(".pic")) {
      picture.classList.add("in");
    }
  };
  addEventListener("beforeprint", finish, { signal });
}

/** The buttons and figures on the pages under /guides. Without a script everything can still be read, followed and selected. */
export function startGuides() {
  const controller = new AbortController();
  const stage = { reduced: matchMedia("(prefers-reduced-motion: reduce)").matches, signal: controller.signal };
  attempt("pictures", () => startPictures(stage));
  attempt("copy", () => startCopy(stage));
  attempt("code", () => startCodeCopy(stage));
  attempt("print", () => startPrint(stage));
  return () => controller.abort();
}
