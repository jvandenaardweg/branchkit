import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/cn";

type Variant = "default" | "inset" | "shell";
type Padding = "md" | "none" | "sm";

const VARIANTS: Record<Variant, string> = {
  default: "flex flex-col gap-3 rounded-xl border border-line bg-panel",
  inset: "flex flex-col gap-2 rounded-lg border border-line bg-panel-2",
  shell: "rounded-2xl border border-line bg-panel",
};

/** Each variant's canonical padding; override with `padding` when a consumer needs less. */
const VARIANT_PADDING: Record<Variant, Padding> = {
  default: "md",
  inset: "sm",
  shell: "none",
};

const PADDINGS: Record<Padding, string> = {
  md: "p-4",
  sm: "px-3 py-2",
  none: "",
};

interface CardProps extends HTMLAttributes<HTMLElement> {
  as?: "div" | "fieldset" | "section";
  /** Renders a `<legend>` — use with `as="fieldset"`. */
  legend?: ReactNode;
  padding?: Padding;
  variant?: Variant;
}

export function Card({ as: Tag = "div", children, className, legend, padding, variant = "default", ...props }: CardProps) {
  return (
    <Tag className={cn(VARIANTS[variant], PADDINGS[padding ?? VARIANT_PADDING[variant]], className)} {...props}>
      {legend ? <legend className="px-1 text-muted text-xs">{legend}</legend> : null}
      {children}
    </Tag>
  );
}
