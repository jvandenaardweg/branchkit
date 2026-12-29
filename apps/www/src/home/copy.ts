import { INSTALLS } from "./commands";
import type { CopyKind } from "./commands";
import { $ } from "./stage";
import type { Stage } from "./stage";

/** One sentence in three pieces: a narrow panel leaves out the last ones, see home.css. */
const COPIED: Record<CopyKind, string[]> = {
  prompt: ["Prompt copied", ", ready to paste", " into your coding agent"],
  install: ["Command copied", ", ready to run", " in your terminal"],
};

const FAILED = ["Copying failed", ", so copy this", " text yourself"];

/** For places that block the clipboard API, such as a page inside a frame. */
function copyOld(text: string) {
  const area = document.createElement("textarea");

  area.value = text;
  area.readOnly = true;
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
  // A menu closes when the focus goes somewhere else, and this one comes right back.
  area.addEventListener("focusin", (event) => event.stopPropagation());
  document.body.append(area);
  area.select();
  let done = false;

  try {
    done = document.execCommand("copy");
  } catch {
    // The visitor gets the text selected instead.
  }

  area.remove();

  return done;
}

async function copyNow(text: string) {
  try {
    await navigator.clipboard.writeText(text);

    return true;
  } catch {
    return copyOld(text);
  }
}

/** Safari only lets a page copy right after the tap. So the copy starts at once, also when its text still has to come. */
export async function copyText(text: string | Promise<string>) {
  if (typeof text === "string") {
    return copyNow(text);
  }

  try {
    const blob = text.then((found) => new Blob([found], { type: "text/plain" }));

    // A browser that refuses the copy doesn't look at the text any more, also not when that fails.
    blob.catch(() => {});
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);

    return true;
  } catch {
    return text.then(copyNow, () => false);
  }
}

/** For a screen reader, which only says what changes. */
export function say(text: string) {
  const live = $("#live");

  live.textContent = "";

  setTimeout(() => {
    live.textContent = text;
  }, 60);
}

/** Cloudflare counts the requests to each address, so this is how many clicks each button gets. See the README. */
function count({ copy, place }: DOMStringMap) {
  // Past the browser's cache, or a second click would not be counted.
  fetch(`/c/${copy}-${place}`, { cache: "no-store" }).catch(() => {
    // Not counted, and nothing the visitor should notice.
  });
}

/** A line leaves the button and draws the outline of the panel, both ways at once. home.css has the motion. */
function trace(panel: HTMLElement, button: HTMLElement) {
  const { left, top, width: w, height: h } = panel.getBoundingClientRect();
  const from = button.getBoundingClientRect();
  const x = Math.min(w - 12, Math.max(12, from.left + from.width / 2 - left));
  // On a phone, the other button can be in between. The line starts under that one then.
  const start = Math.max(from.bottom - top, -16);

  const side = (edge: number, turn: number) =>
    `<path pathLength="1" d="M${x} .5H${edge - turn}Q${edge} .5 ${edge} 3V${h - 3}Q${edge} ${h - 0.5} ${edge - turn} ${h - 0.5}H${x}"/>`;

  panel.insertAdjacentHTML(
    "beforeend",
    `<svg class="trace" aria-hidden="true"><path pathLength="1" d="M${x} ${start}V0"/>${side(0.5, -2.5)}${side(w - 0.5, 2.5)}</svg>`
  );

  const svg = $(".trace", panel);

  svg.addEventListener("animationend", ({ animationName }) => animationName === "settle" && svg.remove());
}

/** The exact text that was copied. A long address breaks after a slash, and a flag such as --yes stays in one piece. */
function breakable(text: string) {
  const parts = document.createDocumentFragment();

  for (const word of text.split(/(\s+)/)) {
    if (word.startsWith("-")) {
      const flag = document.createElement("span");

      flag.style.whiteSpace = "nowrap";
      flag.textContent = word;
      parts.append(flag);
    } else {
      for (const [i, part] of word.split(/(?<=[^/]\/)(?=[^/])/).entries()) {
        if (i) {
          parts.append(document.createElement("wbr"));
        }

        parts.append(part);
      }
    }
  }

  return parts;
}

/** What the panel goes into. In an article and in the top bar's menu there is none: the text is already there. */
const placeFor = (button: HTMLElement) => button.closest<HTMLElement>(".duo, .install, .row");

/** Copy buttons, and the panel that shows what was copied under the button that copied it. */
export function startCopy({ reduced, signal }: Stage) {
  const labels = new WeakMap<HTMLElement, { text: string; timer: number }>();
  let panel: HTMLElement | null = null;
  let leave = 0;
  let opener: HTMLElement | null = null;
  let press: { x: number; y: number } | null = null;

  const close = () => {
    clearTimeout(leave);
    const old = panel;

    if (!old) {
      return;
    }

    panel = null;

    if (old.contains(document.activeElement)) {
      opener?.focus({ preventScroll: true });
    }

    old.classList.add("leaving");
    setTimeout(() => old.remove(), reduced ? 0 : 170);
  };

  /* It stays 12 seconds, and longer while the pointer, the focus or a text selection is in it. */
  const linger = () => {
    clearTimeout(leave);

    leave = window.setTimeout(() => {
      const selection = getSelection();
      const reading = panel?.matches(":hover, :focus-within") || (selection?.toString() && panel?.contains(selection.anchorNode));

      if (reading) {
        linger();
      } else {
        close();
      }
    }, 12_000);
  };

  const copy = async (button: HTMLElement, host: HTMLElement | null) => {
    const kind = button.dataset.copy as CopyKind;
    const { text } = INSTALLS[kind];
    const focused = button === document.activeElement;
    const ok = await copyText(text);

    if (signal.aborted) {
      return;
    }

    const [start, more, most] = ok ? COPIED[kind] : FAILED;

    say(`${start}${more}${most}.`);

    // Copying can take the focus away. Safari doesn't give it to a button on a click, and would show the outline for the keyboard here.
    if (focused) {
      button.focus({ preventScroll: true });
    }

    const label = labels.get(button) ?? { text: button.textContent, timer: 0 };

    clearTimeout(label.timer);
    button.style.minWidth = `${button.offsetWidth}px`;
    button.textContent = ok ? "Copied" : "Copy failed";

    label.timer = window.setTimeout(() => {
      button.textContent = label.text;
      button.style.minWidth = "";
    }, 2000);

    labels.set(button, label);

    if (!host) {
      close();

      if (!ok) {
        getSelection()?.selectAllChildren($("code", button.parentElement as HTMLElement));
      }

      return;
    }

    clearTimeout(leave);
    panel?.remove();
    const said = document.createElement("div");

    panel = said;
    opener = button;
    said.className = ok ? "said" : "said failed";

    said.innerHTML = `<p class="said-head"><svg viewBox="0 0 24 24" aria-hidden="true"><path pathLength="1" d="M12 2.500a9.500 9.500 0 1 1 0 19 9.500 9.500 0 1 1 0-19"/><path pathLength="1" d="${
      ok ? "m7.800 12.400 2.900 2.900 5.500-6" : "M12 7.200v5.800M12 16.500v.01"
    }"/></svg><b>${start}<span class="more">${more}<span class="most">${most}</span></span>.</b></p><button class="said-x" type="button" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button><div class="said-body"><code class="said-text"></code></div>`;

    const code = $(".said-text", said);

    code.append(breakable(text));
    host.append(said);
    // Never opens out of sight.
    said.scrollIntoView({ block: "nearest" });

    if (!reduced) {
      trace(said, button);
    }

    if (!ok) {
      getSelection()?.selectAllChildren(code);
    }

    linger();
  };

  document.addEventListener("keydown", (event) => event.key === "Escape" && close(), { signal });

  /* A click or tap outside closes it. Scrolling, or selecting text and letting go outside, does not. */
  document.addEventListener(
    "pointerdown",
    ({ target, clientX, clientY }) => {
      press = panel && !panel.contains(target as Node) ? { x: clientX, y: clientY } : null;
    },
    { signal }
  );

  document.addEventListener(
    "pointerup",
    ({ target, clientX, clientY }) => {
      const onButton = target instanceof Element && target.closest("[data-copy]");

      if (press && !onButton && Math.hypot(clientX - press.x, clientY - press.y) < 10) {
        close();
      }

      press = null;
    },
    { signal }
  );

  document.addEventListener(
    "click",
    ({ target }) => {
      const at = target as Element;

      if (at.closest(".said-x")) {
        opener?.focus({ preventScroll: true });
        close();

        return;
      }

      const button = at.closest<HTMLElement>("[data-copy]");

      if (!button) {
        return;
      }

      count(button.dataset);
      void copy(button, placeFor(button));
    },
    { signal }
  );

  signal.addEventListener("abort", () => {
    clearTimeout(leave);
    panel?.remove();
  });
}
