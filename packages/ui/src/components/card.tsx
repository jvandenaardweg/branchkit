import { cn } from "@branchkit/ui/lib/utils";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import type { ReactNode, Ref } from "react";

/*
 * shadcn (base-nova) card with an app-customized root — do NOT `shadcn add
 * --overwrite` blindly. The root swaps upstream's single look for the app's
 * variant/padding axes and keeps `as`/`legend` polymorphism (project-form
 * fieldsets), plus `selected` (selection ring), `elevated` (screen-shell drop shadow)
 * and an `lg` padding. The header/title/… slots below are upstream.
 */

const cardVariants = cva("text-card-foreground", {
  variants: {
    variant: {
      default: "flex flex-col gap-3 rounded-xl border border-border bg-card",
      inset: "flex flex-col gap-2 rounded-lg border border-border bg-surface-2",
      shell: "rounded-2xl border border-border bg-card",
    },
    padding: {
      md: "p-4 [--card-spacing:--spacing(4)]",
      sm: "px-3 py-2 [--card-spacing:--spacing(3)]",
      lg: "p-8 [--card-spacing:--spacing(8)]",
      none: "[--card-spacing:--spacing(4)]",
    },
    /** Emphasis ring for the card the user picked elsewhere (e.g. a clicked dashboard row). */
    selected: { true: "ring-1 ring-border-selected" },
    /** Floating drop shadow for a screen-level shell over a backdrop (the setup wizard). */
    elevated: { true: "shadow-[0_8px_50px_0] shadow-black/30" },
  },
  defaultVariants: {
    variant: "default",
    padding: "md",
  },
});

type CardVariantProps = VariantProps<typeof cardVariants>;

/** Each variant's canonical padding; override with `padding` when a consumer needs less. */
const VARIANT_PADDING = {
  default: "md",
  inset: "sm",
  shell: "none",
} as const satisfies Record<NonNullable<CardVariantProps["variant"]>, NonNullable<CardVariantProps["padding"]>>;

interface CardProps extends React.HTMLAttributes<HTMLElement>, Pick<CardVariantProps, "padding"> {
  elevated?: boolean;
  selected?: boolean;
  as?: "div" | "fieldset" | "section";
  /** Renders a `<legend>` — use with `as="fieldset"`. */
  legend?: ReactNode;
  ref?: Ref<HTMLElement>;
  variant?: keyof typeof VARIANT_PADDING;
}

function Card({
  as: Tag = "div",
  children,
  className,
  elevated = false,
  legend,
  padding,
  ref,
  selected = false,
  variant = "default",
  ...props
}: CardProps) {
  return (
    <Tag
      className={cn(cardVariants({ variant, padding: padding ?? VARIANT_PADDING[variant], selected, elevated }), className)}
      data-slot="card"
      // The `as` union makes JSX demand an intersection of all three tags' ref types,
      // which no single Ref<T> satisfies — the public prop stays typed Ref<HTMLElement>.
      ref={ref as never}
      {...props}
    >
      {legend ? <legend className="px-1 text-muted-foreground text-xs">{legend}</legend> : null}
      {children}
    </Tag>
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "group/card-header @container/card-header grid auto-rows-min items-start gap-1 rounded-t-xl has-data-[slot=card-action]:grid-cols-[1fr_auto] has-data-[slot=card-description]:grid-rows-[auto_auto]",
        className
      )}
      data-slot="card-header"
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("font-medium text-base leading-snug", className)} data-slot="card-title" {...props} />;
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("text-muted-foreground text-sm", className)} data-slot="card-description" {...props} />;
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div className={cn("col-start-2 row-span-2 row-start-1 self-start justify-self-end", className)} data-slot="card-action" {...props} />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn(className)} data-slot="card-content" {...props} />;
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex items-center", className)} data-slot="card-footer" {...props} />;
}

export { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle, cardVariants };
