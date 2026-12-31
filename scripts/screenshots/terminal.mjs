// A real shell in a real terminal: xterm.js, which is also the terminal in VS Code, with its colors.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const REPO = join(import.meta.dirname, "../..");
const { resolve } = createRequire(import.meta.url);
const COLUMNS = 100;
/** What can be pressed in a question or in the view, instead of a line that is typed. */
const KEYS = { "<down>": "\u001B[B", "<enter>": "\r", "<esc>": "\u001B", "<up>": "\u001B[A" };

const names = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
const bright = names.map((name) => `bright${name[0].toUpperCase()}${name.slice(1)}`);

const theme = (background, foreground, colors) => ({
  background,
  cursor: foreground,
  foreground,
  ...Object.fromEntries(colors.split(" ").map((color, index) => [[...names, ...bright][index], `#${color}`])),
});

/** The default colors of the terminal in VS Code. */
const THEMES = {
  dark: theme(
    "#1e1e1e",
    "#cccccc",
    "000000 cd3131 0dbc79 e5e510 2472c8 bc3fbc 11a8cd e5e5e5 666666 f14c4c 23d18b f5f543 3b8eea d670d6 29b8db e5e5e5"
  ),
  light: theme(
    "#ffffff",
    "#333333",
    "000000 cd3131 107c10 949800 0451a5 bc05bc 0598bc 555555 666666 cd3131 14ce14 b5ba00 0451a5 bc05bc 0598bc a5a5a5"
  ),
};

const face = (style, weight) => {
  const font = readFileSync(join(import.meta.dirname, `font/JetBrainsMono-${style}.woff2`)).toString("base64");

  return `@font-face { font-family: Mono; font-weight: ${weight}; src: url(data:font/woff2;base64,${font}) }`;
};

/** Do `steps` in `cwd`, and save what the terminal shows then as `<path>-dark.png` and `<path>-light.png`. */
export async function shootTerminal(browser, { cwd, env, path, rows, steps }) {
  const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { height: rows * 20 + 32, width: 1400 } });

  await page.setContent(`<style>${readFileSync(resolve("@xterm/xterm/css/xterm.css"), "utf8")}
    ${face("Regular", 400)} ${face("Bold", 700)} body { margin: 0 } #terminal { display: inline-block; font-variant-ligatures: none; padding: 16px }</style><div id="terminal"></div>`);

  await page.addScriptTag({ path: resolve("@xterm/xterm") });

  const shell = spawn(
    "python3",
    ["-I", join(REPO, "apps/cli/src/testing/terminal.py"), `${COLUMNS}x${rows}`, "bash", "--norc", "--noprofile", "-i"],
    { cwd, env: { ...env, BASH_SILENCE_DEPRECATION_WARNING: "1", PS1: "$ " } }
  );

  // What the terminal itself answers, such as where its cursor is.
  await page.exposeFunction("answer", (data) => void shell.stdin.write(data));

  await page.evaluate(
    async (size) => {
      await Promise.all([document.fonts.load("14px Mono"), document.fonts.load("bold 14px Mono")]);
      globalThis.terminal = new globalThis.Terminal({ ...size, fontFamily: "Mono", fontSize: 14 });
      globalThis.terminal.open(document.querySelector("#terminal"));
      globalThis.terminal.onData(globalThis.answer);
      globalThis.terminal.focus();
    },
    { cols: COLUMNS, rows }
  );

  let changed = Date.now();
  let drawn = Promise.resolve();

  shell.stdout.on("data", (chunk) => {
    changed = Date.now();

    drawn = drawn.then(() =>
      page.evaluate(
        (data) =>
          new Promise((done) =>
            globalThis.terminal.write(
              Uint8Array.from(atob(data), (char) => char.codePointAt(0)),
              done
            )
          ),
        chunk.toString("base64")
      )
    );
  });

  const screen = () =>
    page.evaluate(() => {
      const { active } = globalThis.terminal.buffer;

      return Array.from({ length: active.length }, (_, row) => active.getLine(row).translateToString(true))
        .join("\n")
        .trimEnd();
    });

  /** Wait until nothing has changed for a moment and `ready` says yes to what is on the screen. */
  const until = async (what, ready) => {
    for (const end = Date.now() + 60_000; Date.now() < end; await sleep(25)) {
      await drawn;

      if (Date.now() - changed > 300 && ready(await screen())) {
        return;
      }
    }

    throw new Error(`There is no ${what} after a minute:\n${await screen()}`);
  };

  const untilPrompt = () => until("prompt", (text) => text.split("\n").at(-1) === "$");
  const waitOf = (step) => /^<wait (.+)>$/.exec(step ?? "")?.[1];

  try {
    await untilPrompt();

    for (const [index, step] of steps.entries()) {
      if (waitOf(step)) {
        continue;
      }

      const next = waitOf(steps[index + 1]);
      const times = (text) => text.split(next).length;
      // The line that is typed can have the text in it too.
      const before = next && times(await screen()) + (step in KEYS ? 0 : times(step) - 1);

      changed = Date.now();
      shell.stdin.write(KEYS[step] ?? `${step}\r`);

      if (next) {
        await until(JSON.stringify(next), (text) => times(text) > before);
      } else if (step in KEYS) {
        await until("rest", () => true);
      } else {
        await untilPrompt();
      }
    }

    const lines = (await screen()).split("\n").length;

    if (lines > rows) {
      throw new Error(`There are ${lines} rows, and the picture has room for ${rows}: add --rows ${lines}`);
    }

    const clip = await page.evaluate((count) => {
      const { width } = document.querySelector("#terminal").getBoundingClientRect();
      const { height } = document.querySelector(".xterm-rows > div").getBoundingClientRect();

      return { height: Math.ceil(height * count + 32), width: Math.ceil(width), x: 0, y: 0 };
    }, lines);

    for (const [name, colors] of Object.entries(THEMES)) {
      await page.evaluate((value) => {
        globalThis.terminal.options.theme = value;
        document.body.style.background = value.background;

        return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      }, colors);

      await page.screenshot({ clip, path: `${path}-${name}.png` });
    }
  } finally {
    shell.stdout.removeAllListeners("data");
    shell.stdin.end();
    await drawn;
    await page.close();
  }
}
