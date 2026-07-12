import { Alert } from "@branchkit/ui/components/alert";
import type * as React from "react";

export type NoticeTone = "amber" | "green" | "red";
type Size = "sm" | "md" | "lg";

interface NoticeProps extends React.ComponentProps<"div"> {
  size?: Size;
  tone: NoticeTone;
}

/**
 * Semantic callout block on the shadcn Alert. Status tones only — never use
 * these colors for focus states. Provider-free by design: it must render
 * inside the error boundary before any app providers mount.
 */
export function Notice({ size = "sm", tone, ...props }: NoticeProps) {
  return <Alert size={size} variant={tone} {...props} />;
}
