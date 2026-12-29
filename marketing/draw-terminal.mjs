// Draws terminal.png from session.ansi, which record-session.sh records. Run `node marketing/draw-terminal.mjs` after changing
// something here, look at the picture and commit it. Needs Google Chrome.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const HERE = import.meta.dirname;
const WWW = join(HERE, "../apps/www");
const { chromium } = createRequire(join(WWW, "package.json"))("playwright-core");

/** In CSS pixels. The picture has twice as many. */
const WIDTH = 1600;
const HEIGHT = 900;

/** Lines of the session that are left out, because they say little without the rest. */
const LEFT_OUT = [
  /^Switched to/,
  /^→/,
  /^\.env:/,
  /Restart your app/,
  /^Not compared/,
  /^One table/,
  /^note:/,
  // The rest of that note, on its next line.
  /^-sale\. What/,
  /^Not listed/,
  /^\$$/,
];

/** The colors of the website, for the color codes of a terminal. */
const COLORS = { 31: "#ef6a5a", 32: "#2fbf7d", 33: "#dba63f", 34: "#7fb0ff", 35: "#c792ea", 36: "#6fc7c7" };
const INK = "#f1f0ea";
const DIM = "#a3a29b";
const COMMENT = "#8d8c85";

const ESCAPE = String.fromCodePoint(27);
const CODE = new RegExp(String.raw`${ESCAPE}\[([\d;]*)m`);
const plain = (line) => line.replaceAll(new RegExp(CODE, "g"), "").trimEnd();

const span = (text, color, bold = false) =>
  `<span style="color:${color}${bold ? ";font-weight:600" : ""}">${text.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</span>`;

/** The style after one color code: 0 is none, 1 bold, 2 dim, 22 neither, 39 no color. */
function styleAfter(style, code) {
  if (code === 0) {
    return {};
  }

  if (code === 22) {
    return { color: style.color };
  }

  return {
    ...style,
    ...(code === 1 && { bold: true }),
    ...(code === 2 && { dim: true }),
    ...((code === 39 || COLORS[code]) && { color: COLORS[code] }),
  };
}

function output(line) {
  let style = {};

  // The odd parts are the codes, the even ones the text between them.
  return line
    .split(CODE)
    .map((part, index) => {
      if (index % 2 === 1) {
        style = part.split(";").map(Number).reduce(styleAfter, style);

        return "";
      }

      return part && span(part, style.color ?? (style.dim ? DIM : INK), style.bold);
    })
    .join("");
}

function command(line) {
  const [, text, comment = ""] = plain(line).match(/^\$ (.*?)(\s+#.*)?$/);

  return `${span("$", COLORS[32])} ${span(text, INK, true)}${span(comment, COMMENT)}`;
}

/** `branchkit ls` prints the branch, what it is about and its folder with dots in between. Only in this picture they are columns. */
function inColumns(lines) {
  const ROW = new RegExp(String.raw`^(.*MB${ESCAPE}\[0m\s+${ESCAPE}\[2m)(\S+) · (.*?) · (~\S+)(${ESCAPE}\[0m)\s*(.*)$`);
  const rows = lines.map((line) => line.match(ROW));
  const width = (cell) => Math.max(0, ...rows.map((row) => row?.[cell].length ?? 0));

  return lines.map((line, index) => {
    if (!rows[index]) {
      return line;
    }

    const [, start, branch, about, folder, end, here] = rows[index];

    return `${start}${branch.padEnd(width(2) + 2)}${about.padEnd(width(3) + 2)}${folder.padEnd(width(4))}${end}${here}`;
  });
}

/** The lines of the picture, with one empty line above a command that follows output, and never two empty ones in a row. */
function linesOf(session) {
  const kept = inColumns(session.split("\n").filter((line) => !LEFT_OUT.some((pattern) => pattern.test(plain(line)))));
  const isCommand = (line) => plain(line).startsWith("$ ");
  const spaced = kept.flatMap((line, index) => (index > 0 && isCommand(line) && !isCommand(kept[index - 1]) ? ["", line] : [line]));
  const lines = spaced.filter((line, index) => plain(line) !== "" || (index > 0 && plain(spaced[index - 1]) !== ""));

  while (plain(lines.at(-1)) === "") {
    lines.pop();
  }

  return lines.map((line) => (isCommand(line) ? command(line) : output(line)));
}

/** The green squares of the website, more of them to the bottom right. The same ones each time. */
function squares() {
  const SIZE = 16;
  const GREENS = ["#007d48", "#13935a", "#2fbf7d", "#0b5f3b"];
  let seed = 7;

  const random = () => {
    seed = (seed * 16_807) % 2_147_483_647;

    return seed / 2_147_483_647;
  };

  let drawn = "";

  for (let y = 0; y < HEIGHT; y += SIZE) {
    for (let x = 0; x < WIDTH; x += SIZE) {
      const corner = Math.max(0, (y - 520) / 380) * Math.max(0, (x - 500) / 1100) * 1.9;
      const edge = Math.max(0, (y - 800) / 100) * 0.25;

      if (random() < corner + edge) {
        const green = GREENS[Math.floor(random() * GREENS.length)];

        drawn += `<rect x="${x + 2}" y="${y + 2}" width="12" height="12" fill="${green}" opacity="${(0.35 + random() * 0.6).toFixed(2)}"/>`;
      }
    }
  }

  return `<svg width="${WIDTH}" height="${HEIGHT}">${drawn}</svg>`;
}

const font = readFileSync(join(WWW, "scripts/fonts/GeistMono-Variable.woff2")).toString("base64");
const lines = linesOf(readFileSync(join(HERE, "session.ansi"), "utf-8"));

const PAGE = `<style>
  @font-face { font-family: Mono; src: url(data:font/woff2;base64,${font}); font-weight: 100 900; }
  * { box-sizing: border-box; margin: 0; }
  body { position: relative; width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden; background: #0f0f0e; }
  svg { position: absolute; inset: 0; }
  .window { position: absolute; left: 80px; right: 80px; top: 50%; transform: translateY(-50%); background: #151514; border: 1px solid #3a3a37; border-radius: 14px; box-shadow: 0 30px 80px rgb(0 0 0 / .55); }
  .bar { position: relative; display: flex; align-items: center; gap: 10px; height: 52px; padding: 0 22px; border-bottom: 1px solid #2a2a28; font: 400 18px Mono; color: #9c9b94; }
  .bar i { width: 13px; height: 13px; border-radius: 50%; background: #3a3a37; }
  .bar b { position: absolute; inset: 0; display: grid; place-items: center; font-weight: 400; }
  pre { padding: 28px 40px 32px; font: 400 25px/36px Mono; font-feature-settings: "liga" 0, "calt" 0; }
  pre div { height: 36px; }
  pre div:empty { height: 20px; }
</style>
${squares()}
<div class="window">
  <div class="bar"><i></i><i></i><i></i><b>~/code/shop</b></div>
  <pre>${lines.map((line) => `<div>${line}</div>`).join("")}</pre>
</div>`;

const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=swiftshader"] });

try {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });

  await page.setContent(PAGE);
  await page.evaluate(() => document.fonts.ready);

  const fits = await page.evaluate(() => {
    const text = document.querySelector("pre");

    return text.scrollWidth <= text.clientWidth && document.querySelector(".window").offsetHeight < window.innerHeight - 80;
  });

  if (!fits) {
    throw new Error("The session doesn't fit in the picture: make the text smaller, or leave out more lines.");
  }

  await page.screenshot({ path: join(HERE, "terminal.png") });
  console.log(`Drew marketing/terminal.png, ${WIDTH * 2} × ${HEIGHT * 2}`);
} finally {
  await browser.close();
}
