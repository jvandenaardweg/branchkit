import type { ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/cn";

type Variant = "default" | "destructive" | "ghost" | "outline" | "snapshot";
type Size = "default" | "sm";

const VARIANTS: Record<Variant, string> = {
  default: "bg-green text-black hover:bg-green/90 border border-transparent",
  outline: "bg-panel-2 text-text border border-line hover:border-line-strong hover:bg-panel-3",
  ghost: "bg-transparent text-muted hover:text-text hover:bg-panel-2 border border-transparent",
  destructive: "bg-red-soft text-red border border-red/40 hover:bg-red/20",
  snapshot: "bg-amber text-black hover:bg-amber/90 border border-transparent",
};

const SIZES: Record<Size, string> = {
  default: "h-8 px-3 text-sm",
  sm: "h-7 px-2.5 text-xs",
};

/** Square counterparts of {@link SIZES} — equal width/height, no horizontal padding, for icon-only buttons. */
const SQUARE_SIZES: Record<Size, string> = {
  default: "size-8 text-sm",
  sm: "size-7 text-xs",
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  size?: Size;
  /** Render as a square, icon-only button (equal width/height, no horizontal padding) so a single glyph sits centered. */
  square?: boolean;
  variant?: Variant;
}

export function Button({ className, variant = "outline", size = "default", square = false, type = "button", ...props }: ButtonProps) {
  return (
    <button
      className={cn(
        "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 [&_svg]:size-4",
        VARIANTS[variant],
        (square ? SQUARE_SIZES : SIZES)[size],
        className
      )}
      type={type}
      {...props}
    />
  );
}
