import { INSTALL, PROMPT } from "./commands";
import { $ } from "./stage";
import type { Stage } from "./stage";

const COPIES = {
  prompt: { text: PROMPT, title: "Prompt copied.", next: "Paste it into your coding agent." },
  install: {
    text: INSTALL,
    title: "Install command copied.",
    next: "Run it in your terminal, then <code>branchkit init</code> in your project.",
  },
};
export type CopyKind = keyof typeof COPIES;

/** For places that block the clipboard API, such as a page inside a frame. */
function copyOld(text: string) {
  const area = document.createElement("textarea");
  area.value = text;
  area.readOnly = true;
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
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

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyOld(text);
  }
}

/** Cloudflare counts the requests to each address, so this is how many clicks each button gets. See the README. */
function count({ copy, place }: DOMStringMap) {
  // Past the browser's cache, or a second click would not be counted.
  fetch(`/c/${copy}-${place}`, { cache: "no-store" }).catch(() => {
    // Not counted, and nothing the visitor should notice.
  });
}

/** The ordered 16 by 16 pattern the panel is printed in, 0 to 255. */
function threshold(i: number, j: number) {
  let value = 0;
  for (let bit = 0; bit < 4; bit++) {
    value = value * 4 + [0, 2, 3, 1][((j >> bit) & 1) * 2 + ((i >> bit) & 1)];
  }
  return value;
}

type Cell = [x: number, y: number, at: number, shown: string | null];
const CELL = 4;

/** Paints a canvas of cells over `el` for `length` ms. `at` says when a cell changes, `colour` what it shows. */
function play(
  el: HTMLElement,
  [w, h]: [number, number],
  length: number,
  at: (x: number, y: number, order: number) => number,
  colour: (t: number, at: number) => string | null,
  done?: () => void
) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return;
  }
  const dpr = Math.min(3, devicePixelRatio || 1);
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.scale(dpr, dpr);
  el.append(canvas);
  const cells: Cell[] = [];
  for (let j = 0; j * CELL < h; j++) {
    for (let i = 0; i * CELL < w; i++) {
      cells.push([i * CELL, j * CELL, at(i * CELL, j * CELL, threshold(i, j) / 256), null]);
    }
  }
  const begin = performance.now();
  const frame = (now: number) => {
    const t = now - begin;
    for (const cell of cells) {
      const [x, y, when, shown] = cell;
      const fill = colour(t, when);
      if (fill !== shown) {
        cell[3] = fill;
        ctx.clearRect(x, y, CELL, CELL);
        if (fill) {
          ctx.fillStyle = fill;
          ctx.fillRect(x, y, CELL, CELL);
        }
      }
    }
    if (t < length && el.isConnected) {
      requestAnimationFrame(frame);
    } else {
      canvas.remove();
      done?.();
    }
  };
  frame(begin);
}

/** The panel is covered in cells that fall away in a printed pattern, starting at the button. */
function uncover(el: HTMLElement, from: number) {
  const [w, h] = [el.offsetWidth, el.offsetHeight];
  const far = Math.max(from, w - from) + h;
  play(
    el,
    [w, h],
    840,
    (x, y, order) => ((Math.abs(x - from) + y) / far) * 420 + order * 300,
    (t, at) => (t >= at + 110 ? null : t < at ? "#0f0f0e" : "#2fbf7d")
  );
}

/** The bar behind the title is printed in the same dots, starting at the check mark, once the words can be read. */
function printBar(head: HTMLElement, ok: boolean) {
  const [w, h] = [head.offsetWidth + 2, head.offsetHeight + 2];
  const [fresh, dry] = ok ? ["#2fbf7d", "#007d48"] : ["#ffb3a8", "#ef6a5a"];
  head.classList.add("printing");
  play(
    head,
    [w, h],
    1320,
    (x, _y, order) => 550 + (Math.abs(x - 32) / w) * 380 + order * 260,
    (t, at) => (t <= at ? null : t < at + 110 ? fresh : dry),
    () => head.classList.remove("printing")
  );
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

/** Copy buttons, and the panel that shows what was copied under the button that copied it. */
export function startCopy({ reduced, signal }: Stage) {
  const live = $("#live");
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

  const copy = async (button: HTMLElement) => {
    const kind = button.dataset.copy as CopyKind;
    const host = button.closest<HTMLElement>(".duo, .install, .row, .top");
    if (!host) {
      return;
    }
    const { text, title: done, next: then } = COPIES[kind];
    const ok = await copyText(text);
    if (signal.aborted) {
      return;
    }
    const [title, next] = ok ? [done, then] : ["Copying did not work.", "Select this text and copy it."];
    button.focus({ preventScroll: true });

    const label = labels.get(button) ?? { text: button.textContent, timer: 0 };
    clearTimeout(label.timer);
    button.style.minWidth = `${button.offsetWidth}px`;
    button.textContent = ok ? "Copied" : "Copy failed";
    label.timer = window.setTimeout(() => {
      button.textContent = label.text;
      button.style.minWidth = "";
    }, 2000);
    labels.set(button, label);

    clearTimeout(leave);
    panel?.remove();
    const said = document.createElement("div");
    panel = said;
    opener = button;
    said.className = ok ? "said" : "said failed";
    said.innerHTML = `<p class="said-head"><svg viewBox="0 0 24 24" aria-hidden="true"><path pathLength="1" d="${
      ok ? "m5 12.500 4.500 4.500L19 7.500" : "M12 6v7M12 17.500v.01"
    }"/></svg><b>${title}</b><span>${next}</span></p><button class="said-x" type="button" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button><div class="said-body"><code class="said-text"></code></div>`;
    const code = $(".said-text", said);
    code.append(breakable(text));
    host.append(said);
    if (!host.matches(".top")) {
      // Never opens out of sight.
      said.scrollIntoView({ block: "nearest" });
    }
    if (!reduced) {
      const at = button.getBoundingClientRect();
      uncover(said, at.left + at.width / 2 - said.getBoundingClientRect().left);
      printBar($(".said-head", said), ok);
    }
    if (!ok) {
      getSelection()?.selectAllChildren(code);
    }
    live.textContent = "";
    setTimeout(() => {
      live.textContent = `${title} ${next.replaceAll(/<\/?code>/g, "")}`;
    }, 60);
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
      if (!(target instanceof Element)) {
        return;
      }
      if (target.closest(".said-x")) {
        opener?.focus({ preventScroll: true });
        close();
        return;
      }
      const button = target.closest<HTMLElement>("[data-copy]");
      if (button) {
        count(button.dataset);
        copy(button);
      }
    },
    { signal }
  );
  signal.addEventListener("abort", () => {
    clearTimeout(leave);
    panel?.remove();
  });
}
