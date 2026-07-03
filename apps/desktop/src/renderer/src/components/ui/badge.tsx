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

interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: Tone;
}

export function Badge({ className, tone = "muted", ...props }: BadgeProps) {
  return (
    <span
      className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium text-xs", TONES[tone], className)}
      {...props}
    />
  );
}
