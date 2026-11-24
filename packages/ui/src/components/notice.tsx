import { Alert } from "@branchkit/ui/components/alert";
import type { Tone } from "@branchkit/ui/components/badge";
import { cn } from "@branchkit/ui/lib/utils";
import type * as React from "react";

export type NoticeTone = Extract<Tone, "amber" | "green" | "red">;
type Size = NonNullable<React.ComponentProps<typeof Alert>["size"]>;

interface NoticeProps extends React.ComponentProps<"div"> {
  /** Edge-to-edge strip under a header: square corners, bottom border only. */
  flush?: boolean;
  size?: Size;
  tone: NoticeTone;
}

/**
 * Semantic callout block on the shadcn Alert. Status tones only — never use
 * these colors for focus states. Provider-free by design: it must render
 * inside the error boundary before any app providers mount.
 */
export function Notice({ className, flush = false, size = "sm", tone, ...props }: NoticeProps) {
  return <Alert className={cn(flush && "rounded-none border-x-0 border-t-0", className)} size={size} variant={tone} {...props} />;
}
