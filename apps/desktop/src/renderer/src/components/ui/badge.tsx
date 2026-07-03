import type { HTMLAttributes } from "react";
import { cn } from "../../lib/cn";

export type Tone = "amber" | "green" | "muted" | "purple" | "red";

/** Soft-tone chip classes (soft background + toned text), shared with node accents. */
export const TONES: Record<Tone, string> = {
  green: "bg-green-soft text-green",
  amber: "bg-amber-soft text-amber",
  red: "bg-red-soft text-red",
  purple: "bg-purple-soft text-purple",
  muted: "bg-panel-3 text-muted",
};

/** Solid-background dot classes for the same tones (status dots and swatches). */
export const DOT_TONES: Record<Tone, string> = {
  green: "bg-green",
  amber: "bg-amber",
  red: "bg-red",
  purple: "bg-purple",
  muted: "bg-faint",
};

/** `count` is a fixed 16px circle for a single number/glyph; `default` is the padded chip. */
const BADGE_SIZES = {
  default: "gap-1 px-2 py-0.5 text-xs",
  count: "size-4 justify-center text-[10px] leading-none",
} as const;

interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  size?: keyof typeof BADGE_SIZES;
  tone?: Tone;
}

export function Badge({ className, size = "default", tone = "muted", ...props }: BadgeProps) {
  return <span className={cn("inline-flex items-center rounded-full font-medium", BADGE_SIZES[size], TONES[tone], className)} {...props} />;
}
