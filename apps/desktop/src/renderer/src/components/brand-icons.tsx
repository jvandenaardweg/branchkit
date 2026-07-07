/**
 * Brand marks for the agent integrations (wizard + Integrations tab). These are their
 * own `<svg>`s — NOT the monochrome `base` from icons.tsx — because they are filled
 * shapes, not stroked line icons. Both fill `currentColor`, so consumers tint them:
 * `text-claude` for Claude's starburst (its brand orange), `text-foreground` for Cursor's
 * cube (monochrome on the dark surface). Paths are hand-embedded and tuned for ~20px.
 */
import type { SVGProps } from "react";

const CLAUDE_BURST =
  "M12 11L13.5 6.48L12 1L10.5 6.48ZM12.5 11.13L16.06 7.97L17.5 2.47L13.46 6.47ZM12.87 11.5L17.53 10.54L21.53 6.5L16.03 7.94ZM13 12L17.52 13.5L23 12L17.52 10.5ZM12.87 12.5L16.03 16.06L21.53 17.5L17.53 13.46ZM12.5 12.87L13.46 17.53L17.5 21.53L16.06 16.03ZM12 13L10.5 17.52L12 23L13.5 17.52ZM11.5 12.87L7.94 16.03L6.5 21.53L10.54 17.53ZM11.13 12.5L6.47 13.46L2.47 17.5L7.97 16.06ZM11 12L6.48 10.5L1 12L6.48 13.5ZM11.13 11.5L7.97 7.94L2.47 6.5L6.47 10.54ZM11.5 11.13L10.54 6.47L6.5 2.47L7.94 7.97Z";

/** Claude's radial spark. Tint with `text-claude`. */
export function ClaudeBrandIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg aria-hidden fill="currentColor" viewBox="0 0 24 24" {...props}>
      <path d={CLAUDE_BURST} />
    </svg>
  );
}

/**
 * Cursor's isometric cube: a hexagon silhouette split into three rhombus faces. On the
 * dark surface it renders monochrome (`text-foreground`) with the faces separated by opacity
 * so the 3D form still reads without color.
 */
export function CursorBrandIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg aria-hidden fill="currentColor" viewBox="0 0 24 24" {...props}>
      <path d="M12 2.6L20.14 7.3L12 12L3.86 7.3Z" fillOpacity={1} />
      <path d="M20.14 7.3L20.14 16.7L12 21.4L12 12Z" fillOpacity={0.8} />
      <path d="M3.86 7.3L12 12L12 21.4L3.86 16.7Z" fillOpacity={0.5} />
    </svg>
  );
}
