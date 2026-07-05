import { Input as BaseInput } from "@base-ui/react/input";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "../../lib/cn";

type Variant = "bare" | "default";

const VARIANTS: Record<Variant, string> = {
  default:
    "h-8 rounded-md border border-line bg-panel px-2.5 text-sm text-text outline-none focus:border-line-selected disabled:cursor-not-allowed disabled:opacity-40",
  bare: "min-w-0 flex-1 bg-transparent px-2.5 text-sm text-text outline-none",
};

interface InputProps extends Omit<ComponentProps<typeof BaseInput>, "className"> {
  /** Plain string only — Base UI's state-callback form is not part of this design system. */
  className?: string;
  /** Opt in to mono for technical values (identifiers, paths). Defaults to the Geist sans font. */
  mono?: boolean;
  /** `bare` is borderless, for composing inside InputGroup. */
  variant?: Variant;
}

/** Text input; auto-registers as the control when rendered inside a Field. */
export function Input({ className, mono = false, variant = "default", ...props }: InputProps) {
  return <BaseInput className={cn(VARIANTS[variant], mono && "font-mono", className)} {...props} />;
}

/** Bordered shell for a bare Input plus adjacent buttons/adornments sharing one border. */
export function InputGroup({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "flex h-8 items-stretch overflow-hidden rounded-md border border-line bg-panel focus-within:border-line-selected",
        className
      )}
    >
      {children}
    </div>
  );
}
