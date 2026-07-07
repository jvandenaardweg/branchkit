import type * as React from "react";
import { Toaster as Sonner, type ToasterProps, toast } from "sonner";

/*
 * App customization (keep when re-running `shadcn add sonner`): the app is
 * dark-only (no next-themes), toasts sit bottom-right and auto-dismiss after 5s
 * (hover pauses the timer). Tone dots come from the app's useToast shim.
 */
const Toaster = ({ ...props }: ToasterProps) => (
  <Sonner
    className="toaster group"
    closeButton
    duration={5000}
    position="bottom-right"
    style={
      {
        "--normal-bg": "var(--popover)",
        "--normal-text": "var(--popover-foreground)",
        "--normal-border": "var(--border)",
        "--border-radius": "var(--radius)",
      } as React.CSSProperties
    }
    theme="dark"
    {...props}
  />
);

export { Toaster, toast };
