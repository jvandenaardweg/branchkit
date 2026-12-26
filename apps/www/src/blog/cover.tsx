import { Dot, Label, Picture } from "../home/drawing";
import { Box, Lines, round } from "./scene";
import type { Place, Scene } from "./scene";

const SIZE: [number, number] = [480, 360];
const place: Place = (x, y) => [round(96 + x * 288), round(104 + y * 152)];

/** The picture of an article, on its card and at the top of its page. It is a still: only the figures in the text move. */
export function Cover({ scene }: { scene: Scene }) {
  return (
    <Picture size={SIZE} className="cover still in">
      <rect className="q" x={14} y={14} width={SIZE[0] - 28} height={SIZE[1] - 28} rx={2} />
      <Lines scene={scene} place={place} />
      {scene.things.map(([icon, left, top, ink, number]) => {
        const [x, y] = place(left, top);
        const [right, down] = [left < 0.5 ? -1 : 1, top > 0.6 ? 1 : -1];
        return (
          <g key={number}>
            <Box icon={icon} x={x} y={y} size={66} ink={ink} />
            <path className="q" d={`M${x + right * 30} ${y + down * 14}l${right * 22} ${down * 20}`} />
            <g className="bare num">
              <Dot x={x + right * 61} y={y + down * 39} ink="w" r={11} />
              <Label x={x + right * 61} y={round(y + down * 39 + 4.7)} ink="w">
                {number}
              </Label>
            </g>
          </g>
        );
      })}
    </Picture>
  );
}
