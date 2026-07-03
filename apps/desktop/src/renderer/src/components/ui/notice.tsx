import type { HTMLAttributes } from "react";
import { cn } from "../../lib/cn";

type NoticeTone = "amber" | "green" | "red";
type Size = "md" | "sm";

// Literal strings per tone — Tailwind can't see template-built class names.
const TONES: Record<NoticeTone, string> = {
  red: "border border-red/30 bg-red-soft text-red",
  amber: "border border-amber/30 bg-amber-soft text-amber",
  green: "border border-green/30 bg-green-soft text-green",
};

const SIZES: Record<Size, string> = {
  sm: "rounded-lg px-3 py-2 text-xs",
  md: "rounded-xl px-4 py-2.5 text-sm",
};

interface NoticeProps extends HTMLAttributes<HTMLDivElement> {
  size?: Size;
  tone: NoticeTone;
}

/** Semantic callout block. Status tones only — never use these colors for focus states. */
export function Notice({ className, size = "sm", tone, ...props }: NoticeProps) {
  return <div className={cn(TONES[tone], SIZES[size], className)} {...props} />;
}
