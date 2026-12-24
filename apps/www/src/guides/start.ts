import { copyText, startCopy } from "../home/copy";
import { $, $$, attempt } from "../home/stage";
import type { Stage } from "../home/stage";

/** The button on a block of commands copies it as it is written, without the line breaks that a narrow screen adds. */
function startCodeCopy({ signal }: Stage) {
  const live = $("#live");
  for (const block of $$(".code:not(.out)")) {
    const button = $(".copy", block);
    let timer = 0;
    button.addEventListener(
      "click",
      async () => {
        const ok = await copyText($("code", block).textContent);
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

/** The buttons on the pages under /guides. Without a script everything can still be read, followed and selected. */
export function startGuides() {
  const controller = new AbortController();
  const stage = { reduced: matchMedia("(prefers-reduced-motion: reduce)").matches, signal: controller.signal };
  attempt("copy", () => startCopy(stage));
  attempt("code", () => startCodeCopy(stage));
  return () => controller.abort();
}
