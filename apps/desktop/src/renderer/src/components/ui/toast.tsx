import { toast } from "@pg-worktrees/ui/components/sonner";

/** Toast kind — drives the type-matching colored icon rendered by the shared <Toaster>. */
type ToastType = "success" | "error" | "warning" | "info";

interface ToastSpec {
  description?: string;
  title: string;
  /** Defaults to success. */
  type?: ToastType;
}

/**
 * Transient top-center notifications for finished actions, rendered by the Sonner
 * `<Toaster>` mounted in main.tsx. This shim keeps the app's historical `useToast()(spec)`
 * API while Sonner owns stacking/swipe/hover-pause behavior and the per-type icon.
 */
export function useToast(): (spec: ToastSpec) => void {
  return ({ description, title, type = "success" }) => {
    toast[type](title, { description });
  };
}
