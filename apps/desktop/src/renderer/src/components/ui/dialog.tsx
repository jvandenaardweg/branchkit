import { AlertDialog } from "@base-ui/react/alert-dialog";
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

/**
 * Styled alert-dialog parts. Most consumers want ConfirmDialog; compose these
 * directly only when it can't express the flow.
 */
export const DialogRoot = AlertDialog.Root;

/** Portal + dimmed backdrop + centered popup card. */
export function DialogPopup({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <AlertDialog.Portal>
      <AlertDialog.Backdrop className="fixed inset-0 bg-black/60 backdrop-blur-xs transition-opacity data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
      <AlertDialog.Popup
        className={cn(
          "fixed top-1/2 left-1/2 flex w-full max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-xl border border-line bg-panel p-4 shadow-xl outline-none",
          "transition-[opacity,transform] data-[ending-style]:scale-95 data-[starting-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0",
          className
        )}
      >
        {children}
      </AlertDialog.Popup>
    </AlertDialog.Portal>
  );
}

export function DialogTitle({ children }: { children: ReactNode }) {
  return <AlertDialog.Title className="font-medium text-sm text-text">{children}</AlertDialog.Title>;
}

export function DialogDescription({ children }: { children: ReactNode }) {
  return <AlertDialog.Description className="text-muted text-xs leading-relaxed">{children}</AlertDialog.Description>;
}

export function DialogActions({ children }: { children: ReactNode }) {
  return <div className="flex gap-2 pt-1">{children}</div>;
}
