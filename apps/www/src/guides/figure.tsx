import type { ReactNode } from "react";

import { Picture } from "../home/drawing";
import { FIGURES } from "./figures";
import { Box, Lines, Mark, round, Sheet, timesOf } from "./scene";
import type { Place, Scene } from "./scene";

/** Drawn for the width it gets, so that lines and numbers are as large on a phone as on a desktop. */
function Drawing({ scene, wide = false }: { scene: Scene; wide?: boolean }) {
  const [width, side] = wide ? [720, 120] : [480, 78];
  // Things in one row need less paper.
  const height = scene.things.every((thing) => thing[2] === 0.5) ? 200 : 290;
  const place: Place = (x, y) => [round(side + x * (width - 2 * side)), round(height / 2 - 61 + y * 122)];
  const at = timesOf(scene);
  const marks = scene.things.map(([, left, top, , number], i) => {
    const [x, y] = place(left, top);
    return { x: x + (left < 0.3 ? -36 : 36), y: y + (top > 0.6 ? 36 : -36), number, at: at.thing[i] };
  });
  if (scene.mark) {
    const [left, top, number] = scene.mark;
    const [x, y] = place(left, top);
    marks.push({ x, y, number, at: at.line[at.line.length - 1] + 0.3 });
  }
  return (
    <Picture size={[width, height]} className={wide ? "on-wide" : "on-narrow"}>
      <Sheet size={[width, height]} edge={8} />
      <Lines scene={scene} place={place} at={at.line} />
      {scene.things.map(([icon, left, top, ink], i) => {
        const [x, y] = place(left, top);
        return <Box icon={icon} x={x} y={y} size={54} ink={ink} at={at.thing[i]} key={`${left} ${top}`} />;
      })}
      {marks.map(({ number, ...mark }) => (
        <Mark {...mark} r={12.5} key={`${mark.x} ${mark.y}`}>
          {number}
        </Mark>
      ))}
    </Picture>
  );
}

/** In a guide: `children` is a numbered list, with a line for every number in the drawing. */
export function Figure({ of, title, children }: { of: keyof typeof FIGURES; title: string; children: ReactNode }) {
  return (
    <figure className="fig">
      <Drawing scene={FIGURES[of]} />
      <Drawing scene={FIGURES[of]} wide />
      <figcaption>
        <p>
          <b>{title}</b>
        </p>
        {children}
      </figcaption>
    </figure>
  );
}
