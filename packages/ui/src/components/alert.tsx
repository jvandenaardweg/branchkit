import { cn } from "@branchkit/ui/lib/utils";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

/*
 * shadcn (base-nova) alert with app customizations — do NOT `shadcn add
 * --overwrite` blindly:
 *   - tone variants (amber/green/red) added for the app's Notice callouts.
 *   - a size axis added (padding/rounding/text pulled out of the upstream base):
 *     sm dense callout, md upstream default density, lg screen-level banner.
 *   - tone variants re-scope the neutral tokens (--muted-foreground, --input,
 *     --muted) to tone-tinted values, so nested primitives (outline/ghost
 *     Buttons, muted spans, AlertDescription) harmonize with the tint instead
 *     of dropping to neutral gray. Focus rings stay neutral (--ring untouched).
 *   - `<tone>-outline` variants (Notice `outline`): a toned border only — no fill, no
 *     token re-scoping, inherited text — for set-apart blocks like a danger zone; and a
 *     `panel` size (rounded-xl p-4, inherited text size) for them.
 */

const alertVariants = cva(
  "group/alert relative grid w-full gap-0.5 border text-left has-data-[slot=alert-action]:relative has-[>svg]:grid-cols-[auto_1fr] has-[>svg]:gap-x-2 has-data-[slot=alert-action]:pr-18 *:[svg:not([class*='size-'])]:size-4 *:[svg]:row-span-2 *:[svg]:translate-y-0.5 *:[svg]:text-current",
  {
    variants: {
      variant: {
        default: "border-border bg-card text-card-foreground",
        destructive: "border-border bg-card text-destructive *:data-[slot=alert-description]:text-destructive/90 *:[svg]:text-current",
        // App tones (Notice): soft background + toned border/text. Status colors only.
        amber:
          "border-amber/30 bg-amber-soft text-amber [--input:color-mix(in_oklch,var(--amber)_40%,transparent)] [--muted-foreground:color-mix(in_oklch,var(--amber)_65%,transparent)] [--muted:color-mix(in_oklch,var(--amber)_20%,transparent)]",
        green:
          "border-green/30 bg-green-soft text-green [--input:color-mix(in_oklch,var(--green)_40%,transparent)] [--muted-foreground:color-mix(in_oklch,var(--green)_65%,transparent)] [--muted:color-mix(in_oklch,var(--green)_20%,transparent)]",
        "amber-outline": "border-amber/40 bg-transparent",
        "green-outline": "border-green/40 bg-transparent",
        "red-outline": "border-red/40 bg-transparent",
        red: "border-red/30 bg-red-soft text-red-bright [--input:color-mix(in_oklch,var(--red)_45%,transparent)] [--muted-foreground:color-mix(in_oklch,var(--red-bright)_65%,transparent)] [--muted:color-mix(in_oklch,var(--red)_25%,transparent)]",
      },
      size: {
        sm: "rounded-lg px-3 py-2 text-xs",
        md: "rounded-lg px-2.5 py-2 text-sm",
        lg: "rounded-xl px-4 py-2.5 text-sm",
        panel: "rounded-xl p-4",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "md",
    },
  }
);

function Alert({ className, variant, size, ...props }: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return <div className={cn(alertVariants({ variant, size }), className)} data-slot="alert" role="alert" {...props} />;
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "font-medium group-has-[>svg]/alert:col-start-2 [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground",
        className
      )}
      data-slot="alert-title"
      {...props}
    />
  );
}

function AlertDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "text-balance text-muted-foreground text-sm md:text-pretty [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground [&_p:not(:last-child)]:mb-4",
        className
      )}
      data-slot="alert-description"
      {...props}
    />
  );
}

function AlertAction({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("absolute top-2 right-2", className)} data-slot="alert-action" {...props} />;
}

export { Alert, AlertAction, AlertDescription, AlertTitle, alertVariants };
