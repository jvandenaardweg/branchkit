import { INSTALL, PROMPT, SKILL_INSTALL } from "./commands";
import { threshold } from "./printer";
import { $, ratio } from "./scenes";
import type { Stage } from "./scenes";

const COPIES = {
  prompt: { text: PROMPT, title: "Prompt copied.", next: "Paste it into your coding agent." },
  install: { text: INSTALL, title: "Install command copied.", next: "Run it in your terminal." },
  skill: { text: SKILL_INSTALL, title: "Command copied.", next: "Run it in your terminal." },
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

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyOld(text);
  }
}

/** The panel is covered in cells that fall away in the pattern the databases are printed in, starting at the button. */
function uncover(el: HTMLElement, from: number) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return;
  }
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const dpr = ratio();
  const size = 4;
  const far = Math.max(from, w - from) + h;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.scale(dpr, dpr);
  el.append(canvas);
  const cells: [number, number, number][] = [];
  for (let j = 0; j * size < h; j++) {
    for (let i = 0; i * size < w; i++) {
      const [x, y] = [i * size, j * size];
      cells.push([x, y, ((Math.abs(x - from) + y) / far) * 420 + (threshold(i, j) / 256) * 300]);
    }
  }
  const begin = performance.now();
  const frame = (now: number) => {
    const t = now - begin;
    ctx.clearRect(0, 0, w, h);
    for (const [x, y, at] of cells) {
      if (t < at + 110) {
        ctx.fillStyle = t < at ? "#0f0f0e" : "#2fbf7d";
        ctx.fillRect(x, y, size, size);
      }
    }
    if (t < 840 && el.isConnected) {
      requestAnimationFrame(frame);
    } else {
      canvas.remove();
    }
  };
  frame(begin);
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
export function startCopy({ reduced, signal }: Stage, makeRoom: (el: HTMLElement | null) => void) {
  const live = $("#live");
  const hero = $(".hero");
  const labels = new WeakMap<HTMLElement, { text: string; timer: number }>();
  let panel: HTMLElement | null = null;
  let leave = 0;

  const close = () => {
    clearTimeout(leave);
    const old = panel;
    if (!old) {
      return;
    }
    panel = null;
    old.classList.add("leaving");
    hero.classList.remove("has-said");
    makeRoom(null);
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

  const press = async (button: HTMLElement) => {
    const host = button.closest<HTMLElement>(".duo, .install, .row, .top");
    if (!host) {
      return;
    }
    const { text, title: done, next: then } = COPIES[button.dataset.copy as CopyKind];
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
    said.className = ok ? "said" : "said failed";
    said.innerHTML = `<p class="said-head"><svg viewBox="0 0 24 24" aria-hidden="true"><path pathLength="1" d="${
      ok ? "m5 12.500 4.500 4.500L19 7.500" : "M12 6v7M12 17.500v.01"
    }"/></svg><b>${title}</b><span>${next}</span></p><code class="said-text"></code>`;
    const code = $(".said-text", said);
    code.append(breakable(text));
    host.append(said);
    if (host.matches(".duo")) {
      hero.classList.add("has-said");
      makeRoom(said);
    } else {
      hero.classList.remove("has-said");
      makeRoom(null);
    }
    if (!host.matches(".top")) {
      // Never opens out of sight.
      said.scrollIntoView({ block: "nearest" });
    }
    if (!reduced) {
      const at = button.getBoundingClientRect();
      uncover(said, at.left + at.width / 2 - said.getBoundingClientRect().left);
    }
    if (!ok) {
      getSelection()?.selectAllChildren(code);
    }
    live.textContent = "";
    setTimeout(() => {
      live.textContent = `${title} ${next}`;
    }, 60);
    linger();
  };

  document.addEventListener("keydown", (event) => event.key === "Escape" && close(), { signal });
  document.addEventListener(
    "click",
    (event) => {
      const button = (event.target as Element).closest<HTMLElement>("[data-copy]");
      if (button) {
        press(button);
      }
    },
    { signal }
  );
  signal.addEventListener("abort", () => {
    clearTimeout(leave);
    panel?.remove();
  });
}
