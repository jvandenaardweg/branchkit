import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "@pg-worktrees/ui/lib/utils";
import { cva, type VariantProps } from "class-variance-authority";

/*
 * shadcn (base-nova) badge with the app's tone system replacing the upstream
 * variant axis — do NOT `shadcn add --overwrite` blindly. Tones are status
 * colors (see globals.css); never use them for focus states.
 */

export type Tone = "amber" | "green" | "muted" | "purple" | "red";

/** Soft-tone chip classes (soft background + toned text), shared with node accents. */
export const TONES: Record<Tone, string> = {
  green: "bg-green-soft text-green",
  amber: "bg-amber-soft text-amber",
  red: "bg-red-soft text-red-bright",
  purple: "bg-purple-soft text-purple-bright",
  muted: "bg-surface-3 text-muted-foreground",
};

/** Solid-background dot classes for the same tones (status dots and swatches). */
export const DOT_TONES: Record<Tone, string> = {
  green: "bg-green",
  amber: "bg-amber",
  red: "bg-red",
  purple: "bg-purple",
  muted: "bg-faint",
};

const badgeVariants = cva("inline-flex w-fit shrink-0 items-center overflow-hidden whitespace-nowrap rounded-full font-medium", {
  variants: {
    tone: TONES,
    /** `count` is a fixed 16px circle for a single number/glyph; `default` is the padded chip. */
    size: {
      default: "gap-1 px-2 py-0.5 text-xs",
      count: "size-4 justify-center text-[10px] leading-none",
    },
  },
  compoundVariants: [
    // A surface-3 chip melts into surface-3 rows (hover/selected); the inset ring keeps its shape.
    { tone: "muted", class: "ring-1 ring-border-strong ring-inset" },
  ],
  defaultVariants: {
    tone: "muted",
    size: "default",
  },
});

function Badge({
  className,
  tone = "muted",
  size = "default",
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">({ className: cn(badgeVariants({ tone, size }), className) }, props),
    render,
    state: {
      slot: "badge",
      tone,
    },
  });
}

export { Badge, badgeVariants };
