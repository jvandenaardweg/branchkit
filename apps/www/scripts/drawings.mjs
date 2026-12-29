// The drawings on the images for link previews of the homepage, the overview, the author and the page about Branchkit.
// They have the boxes, lines and icons of the pictures on the homepage (src/home/drawing.tsx), with thicker lines, as people
// see these images small. The database and the icons are the same shapes as there: change them in both.

const COLORS = { white: "#f1f0ea", green: "#2fbf7d", ground: "#0f0f0e", quiet: "#45443f" };
const THICK = 3.5;

/** On a grid of 24 by 24. */
const ICONS = {
  bot: "M12 8V5.500M13.300 4.200a1.300 1.300 0 1 1-2.600 0a1.300 1.300 0 0 1 2.600 0M6.500 8h11a2 2 0 0 1 2 2v7.500a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2zM9 12.500v2.500M15 12.500v2.500M2 12.500v2.500M22 12.500v2.500",
  branch:
    "M7 8.500v7M17 8.500c0 6-10 2.500-10 7M9.500 6a2.500 2.500 0 1 1-5 0a2.500 2.500 0 0 1 5 0M19.500 6a2.500 2.500 0 1 1-5 0a2.500 2.500 0 0 1 5 0M9.500 18a2.500 2.500 0 1 1-5 0a2.500 2.500 0 0 1 5 0",
  page: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
  logo: "M12 2 2 7l10 5 10-5-10-5ZM2 12l10 5 10-5M2 17l10 5 10-5",
};

const box = (x, y, size, color, icon, label) => ({ x, y, size, color, icon, label });

/** Each line goes from the right of one box to the left of another. */
const fan = (first, ...others) => ({ boxes: [first, ...others], lines: others.map((other) => [first, other]) });
const pairs = (...list) => ({ boxes: list.flat(), lines: list });

const DRAWINGS = {
  home: fan(
    box(852, 300, 156, "white", "database", "main"),
    box(1076, 158, 116, "green", "database", "add-sale"),
    box(1076, 424, 116, "green", "database", "fix-tax")
  ),
  about: pairs(...[150, 300, 450].map((y) => [box(838, y, 104, "white", "branch"), box(1076, y, 104, "green", "database")])),
  author: fan(box(874, 300, 204, "white", "photo"), box(1090, 300, 116, "green", "logo")),
  blog: fan(
    box(852, 300, 156, "white", "page"),
    box(1076, 150, 104, "green", "branch"),
    box(1076, 300, 104, "green", "database"),
    box(1076, 450, 104, "green", "bot")
  ),
};

/** A database of three layers. */
function database({ x, y, color }, width) {
  const [rx, ry, top, third] = [width / 2, width * 0.17, y - width * 0.29, (width * 0.58) / 3];
  const [left, right] = [x - rx, x + rx];
  const rim = (layer) => `M${left} ${top + third * layer}A${rx} ${ry} 0 0 0 ${right} ${top + third * layer}`;
  const lid = `M${left} ${top}A${rx} ${ry} 0 0 1 ${right} ${top}A${rx} ${ry} 0 0 1 ${left} ${top}`;
  const wall = `V${top + third * 3}A${rx} ${ry} 0 0 0 ${right} ${top + third * 3}V${top}`;

  return `<path d="${lid}${wall}${rim(1)}${rim(2)}" stroke="${COLORS[color]}" stroke-width="${THICK}" />`;
}

function iconOf(place, size) {
  if (place.icon === "database") {
    return database(place, size);
  }

  const [x, y, scale] = [place.x - size / 2, place.y - size / 2, size / 24];

  return `<path transform="translate(${x} ${y}) scale(${scale})" d="${ICONS[place.icon]}" stroke="${COLORS[place.color]}" stroke-width="${THICK / scale}" />`;
}

function drawBox(place, photo) {
  const { x, y, size, color, icon, label } = place;
  const shape = `x="${x - size / 2}" y="${y - size / 2}" width="${size}" height="${size}"`;
  const round = `rx="${size * 0.1}"`;
  const edge = `stroke="${COLORS[color]}" stroke-width="${THICK}"`;

  const name = label
    ? `<text x="${x}" y="${y + size / 2 + 36}" text-anchor="middle" font-family="Mono" font-weight="500" font-size="24" letter-spacing="-0.5" fill="${COLORS.white}" stroke="${COLORS.ground}" stroke-width="9" paint-order="stroke">${label}</text>`
    : "";

  if (icon === "photo") {
    return `<clipPath id="photo"><rect ${shape} ${round} /></clipPath><image href="${photo}" ${shape} clip-path="url(#photo)" /><rect ${shape} ${round} ${edge} />`;
  }

  return `<rect ${shape} ${round} ${edge} fill="${COLORS.ground}" />${iconOf(place, size * 0.52)}${name}`;
}

/** The dashed lines go through the middle of the boxes, and fade out at both ends. */
function dashes(boxes) {
  const vertical = [...new Set(boxes.map(({ x }) => x))].map((x) => [x, 8, x, 622]);
  const horizontal = [...new Set(boxes.map(({ y }) => y))].map((y) => [720, y, 1196, y]);

  return [...vertical, ...horizontal]
    .map(
      ([x1, y1, x2, y2], i) => `
        <linearGradient id="fade${i}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">
          <stop stop-color="${COLORS.quiet}" stop-opacity="0" /><stop offset="0.25" stop-color="${COLORS.quiet}" />
          <stop offset="0.75" stop-color="${COLORS.quiet}" /><stop offset="1" stop-color="${COLORS.quiet}" stop-opacity="0" />
        </linearGradient>
        <path d="M${x1} ${y1}L${x2} ${y2}" stroke="url(#fade${i})" stroke-width="2" stroke-dasharray="9 9" />`
    )
    .join("");
}

function drawLine([from, to]) {
  const [x1, x2] = [from.x + from.size / 2, to.x - to.size / 2];
  const middle = (x1 + x2) / 2;

  const dot = (x, { y, color }) =>
    `<circle cx="${x}" cy="${y}" r="8" fill="${COLORS.ground}" stroke="${COLORS[color]}" stroke-width="${THICK}" />`;

  return {
    line: `<path d="M${x1} ${from.y}C${middle} ${from.y} ${middle} ${to.y} ${x2} ${to.y}" stroke="${COLORS.green}" stroke-width="${THICK}" />`,
    dots: dot(x1, from) + dot(x2, to),
  };
}

/** The drawing of a page as an SVG. An article or a page of the docs has none. */
export function drawingOf(name, photo) {
  if (!DRAWINGS[name]) {
    return "";
  }

  const { boxes, lines } = DRAWINGS[name];
  const drawn = lines.map(drawLine);

  return `<svg class="drawing" width="1200" height="630" fill="none" stroke-linecap="round" stroke-linejoin="round">
    ${dashes(boxes)}
    ${drawn.map(({ line }) => line).join("")}
    ${boxes.map((place) => drawBox(place, photo)).join("")}
    ${drawn.map(({ dots }) => dots).join("")}
  </svg>`;
}

/** Where the labels are, so that no square comes behind them. */
export const labelsOf = (name) =>
  (DRAWINGS[name]?.boxes ?? [])
    .filter(({ label }) => label)
    .map(({ x, y, size }) => ({ left: x - 68, right: x + 68, top: y + size / 2 + 4, bottom: y + size / 2 + 52 }));
