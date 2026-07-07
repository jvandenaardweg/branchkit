import { DOT_TONES } from "@pg-worktrees/ui/components/badge";
import { toast } from "@pg-worktrees/ui/components/sonner";
import { cn } from "@pg-worktrees/ui/lib/utils";

interface ToastSpec {
  description?: string;
  title: string;
  /** Success = green (default), failure = red. */
  tone?: "green" | "red";
}

/**
 * Transient bottom-right notifications for finished actions, rendered by the
 * Sonner `<Toaster>` mounted in main.tsx. This shim keeps the app's historical
 * `useToast()(spec)` API while Sonner owns stacking/swipe/hover-pause behavior.
 */
export function useToast(): (spec: ToastSpec) => void {
  return ({ description, title, tone = "green" }) => {
    toast(title, {
      description,
      icon: <span className={cn("inline-block size-2 rounded-full", DOT_TONES[tone])} />,
    });
  };
}
