import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { Spinner } from "@branchkit/ui/components/spinner";
import { cn } from "@branchkit/ui/lib/utils";
import { cva, type VariantProps } from "class-variance-authority";

/*
 * shadcn (base-nova) button with app customizations — do NOT `shadcn add --overwrite`
 * blindly; re-apply the marked blocks after diffing (`shadcn add button --diff`):
 *   - `destructive` restyled to the app's soft treatment (soft red bg + toned text).
 *   - `snapshot` variant added (amber fill, black text) for base/snapshot overwrites.
 *   - `ghost` keeps the app's muted resting text.
 *   - `square` boolean maps the text sizes onto the icon sizes (icon-only buttons).
 *   - `gap-1.5` (icon↔text) on every size (stock sm/xs use gap-1).
 *   - `loading` boolean: leading spinner + aria-busy + disabled — the one busy-button
 *     pattern; never hand-roll a spinner inside a Button.
 *   - `floating` variant + `pill` size: the round "jump to latest" pill over a scrolled log.
 *   - `nav` variant + `row` size: a full-width settings sub-nav row (aria-current=page = selected).
 *   - `reveal` variant: borderless mono text that turns green/underlined on hover (path reveal).
 *   - `inline` boolean drops the size's height and padding so a link-style button hugs text.
 */

const BUTTON_VARIANTS = {
  default: "bg-primary text-primary-foreground hover:bg-primary/80",
  outline:
    "border-border bg-background hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50",
  secondary:
    "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
  // App: resting text stays muted (icon buttons recede until hovered).
  ghost:
    "text-muted-foreground hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
  // App: soft destructive treatment (data loss), not a filled red button.
  destructive: "border-red/40 bg-red-soft text-red-bright hover:bg-red/20",
  // App: amber-filled confirm for base/snapshot overwrites (ConfirmDialog tone).
  snapshot: "bg-amber text-black hover:bg-amber/90",
  link: "text-primary underline-offset-4 hover:underline",
  // App: floating pill over a scrolled log (jump to latest). Pair with size="pill".
  floating:
    "border-border-strong bg-surface-3 bg-clip-border font-normal text-muted-foreground shadow-md transition-colors hover:text-foreground focus-visible:border-border-strong focus-visible:ring-2 focus-visible:ring-ring",
  // App: settings sub-nav row; aria-current=page marks the selected row. Pair with size="row".
  nav: "justify-start text-left font-normal text-muted-foreground transition-colors hover:bg-surface-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-surface-3 aria-[current=page]:text-foreground aria-[current=page]:hover:bg-surface-3",
  // App: borderless mono text that reveals as a link on hover (click-to-reveal paths).
  reveal: "border-0 font-mono font-normal text-foreground transition-none hover:text-green hover:underline",
} as const;

const buttonVariants = cva(
  "group/button inline-flex shrink-0 cursor-pointer select-none items-center justify-center whitespace-nowrap rounded-lg border border-transparent bg-clip-padding font-medium text-sm outline-none transition-all focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: BUTTON_VARIANTS,
      size: {
        default: "h-8 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        xs: "h-6 gap-1.5 in-data-[slot=button-group]:rounded-lg rounded-[min(var(--radius-md),10px)] px-2 text-xs has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1.5 in-data-[slot=button-group]:rounded-lg rounded-[min(var(--radius-md),12px)] px-2.5 text-[0.8rem] has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        icon: "size-8",
        "icon-xs":
          "size-6 in-data-[slot=button-group]:rounded-lg rounded-[min(var(--radius-md),10px)] [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7 in-data-[slot=button-group]:rounded-lg rounded-[min(var(--radius-md),12px)]",
        "icon-lg": "size-9",
        // App: content-height sizes for the floating pill and nav-row variants.
        pill: "h-auto gap-1 rounded-full px-2.5 py-1 text-xs",
        row: "h-auto gap-2.5 border-0 px-2 py-2",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

/** Variant/size keys, for the gallery's exhaustive rendering. */
const BUTTON_VARIANT_KEYS = Object.keys(BUTTON_VARIANTS) as (keyof typeof BUTTON_VARIANTS)[];

/** `square` maps each text size onto its icon-only counterpart. */
const SQUARE_SIZES = {
  default: "icon",
  xs: "icon-xs",
  sm: "icon-sm",
  lg: "icon-lg",
} as const;

/**
 * Spinner scale per size, matching the per-size svg sizes in the cva strings: Spinner
 * carries its own size- class, so the base `[&_svg:not([class*='size-'])]` rules skip it.
 * Sizes not listed keep Spinner's default size-4.
 */
const SPINNER_SIZES: Partial<Record<NonNullable<VariantProps<typeof buttonVariants>["size"]>, string>> = {
  xs: "size-3",
  "icon-xs": "size-3",
  sm: "size-3.5",
  "icon-sm": "size-3.5",
};

type ButtonProps = ButtonPrimitive.Props &
  VariantProps<typeof buttonVariants> & {
    /** Render as a square, icon-only button (equal width/height, no horizontal padding) so a single glyph sits centered. */
    square?: boolean;
    /** Busy state: shows a leading spinner, sets aria-busy, and disables the button. */
    loading?: boolean;
    /** Hug the content: drops the size's fixed height and padding (link-style buttons inside running text). */
    inline?: boolean;
  };

function Button({
  children,
  className,
  disabled,
  inline = false,
  loading = false,
  variant = "default",
  size = "default",
  square = false,
  ...props
}: ButtonProps) {
  const resolvedSize = square && size && size in SQUARE_SIZES ? SQUARE_SIZES[size as keyof typeof SQUARE_SIZES] : size;
  const spinnerSize = resolvedSize ? SPINNER_SIZES[resolvedSize] : undefined;

  return (
    <ButtonPrimitive
      aria-busy={loading || undefined}
      className={cn(buttonVariants({ variant, size: resolvedSize }), inline && "h-auto p-0", className)}
      data-slot="button"
      disabled={loading || disabled}
      {...props}
    >
      {loading ? <Spinner aria-hidden className={spinnerSize} data-icon="inline-start" /> : null}
      {children}
    </ButtonPrimitive>
  );
}

export { BUTTON_VARIANT_KEYS, Button, buttonVariants };
