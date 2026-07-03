import { Toast } from "@base-ui/react/toast";
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";
import { DOT_TONES } from "./badge";

interface ToastSpec {
  description?: string;
  title: string;
  /** Success = green (default), failure = red. */
  tone?: "green" | "red";
}

/**
 * Transient bottom-right notifications for finished actions. Auto-dismiss after
 * 5s (hover pauses the timer); dismissible via the ✕ or swipe.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  return (
    <Toast.Provider timeout={5000}>
      {children}
      <ToastViewport />
    </Toast.Provider>
  );
}

export function useToast(): (spec: ToastSpec) => void {
  const manager = Toast.useToastManager();
  return ({ description, title, tone = "green" }) => {
    manager.add({ description, title, type: tone });
  };
}

function ToastViewport() {
  const { toasts } = Toast.useToastManager();
  return (
    <Toast.Portal>
      <Toast.Viewport className="fixed right-4 bottom-4 z-50 flex w-80 flex-col-reverse gap-2 outline-none">
        {toasts.map((toast) => (
          <Toast.Root
            className={cn(
              "flex items-start gap-2 rounded-lg border border-line bg-panel-2 px-3 py-2 shadow-lg",
              "transition-[opacity,transform] data-[ending-style]:translate-y-2 data-[starting-style]:translate-y-2 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0"
            )}
            key={toast.id}
            toast={toast}
          >
            <span className={cn("mt-1 size-2 shrink-0 rounded-full", DOT_TONES[toast.type === "red" ? "red" : "green"])} />
            <div className="min-w-0 flex-1">
              <Toast.Title className="font-medium text-text text-xs" />
              <Toast.Description className="text-muted text-xs" />
            </div>
            <Toast.Close aria-label="Dismiss" className="shrink-0 cursor-pointer text-faint text-xs hover:text-text">
              ✕
            </Toast.Close>
          </Toast.Root>
        ))}
      </Toast.Viewport>
    </Toast.Portal>
  );
}
