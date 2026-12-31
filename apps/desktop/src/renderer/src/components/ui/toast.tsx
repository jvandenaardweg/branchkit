import { toast } from "@branchkit/ui/components/sonner";

import { ERROR_MS } from "../../lib/report-failure";

/** Toast kind — drives the type-matching colored icon rendered by the shared <Toaster>. */
type ToastType = "success" | "error" | "warning" | "info";

interface ToastSpec {
  description?: string;
  title: string;
  /** Defaults to success. */
  type?: ToastType;
}

/**
 * Longer on-screen time for the toasts a user must actually read and act on: errors and
 * warnings can carry a sentence of failure detail that 5s doesn't cover. success/info keep
 * the Sonner `<Toaster>` default (5s) by leaving `duration` undefined.
 */
const TOAST_DURATIONS: Partial<Record<ToastType, number>> = { error: ERROR_MS, warning: 8000 };

// Module-level so useToast() is referentially stable: the dispatcher is a dep of
// use-action-runner's `run` useCallback, which feeds the topology context value and
// memo'd components — a per-render closure here silently defeats that whole chain.
const dispatchToast = ({ description, title, type = "success" }: ToastSpec): void => {
  toast[type](title, { description, duration: TOAST_DURATIONS[type] });
};

/**
 * Transient top-center notifications for finished actions, rendered by the Sonner
 * `<Toaster>` mounted in main.tsx. This shim keeps the app's historical `useToast()(spec)`
 * API while Sonner owns stacking/swipe/hover-pause behavior and the per-type icon.
 */
export function useToast(): (spec: ToastSpec) => void {
  return dispatchToast;
}
