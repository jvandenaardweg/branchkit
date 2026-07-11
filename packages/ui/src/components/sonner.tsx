import { CircleCheck, CircleX, Info, TriangleAlert } from "lucide-react";
import type * as React from "react";
import { Toaster as Sonner, type ToasterProps, toast } from "sonner";

/*
 * App customization (keep when re-running `shadcn add sonner`): the app is
 * dark-only (no next-themes), toasts sit top-center and auto-dismiss after 5s
 * (hover pauses the timer). Each toast type carries an icon tinted to its matching
 * status token (success=green, info=purple, warning=amber, error=red). The app
 * shifts the center within the content area (excluding the sidebar) via the
 * `--branchkit-sidebar-width` CSS var — see apps/desktop globals.css.
 */
const Toaster = ({ ...props }: ToasterProps) => (
  <Sonner
    className="toaster group"
    closeButton
    duration={5000}
    icons={{
      error: <CircleX className="size-4" style={{ color: "var(--red)" }} />,
      info: <Info className="size-4" style={{ color: "var(--purple)" }} />,
      success: <CircleCheck className="size-4" style={{ color: "var(--green)" }} />,
      warning: <TriangleAlert className="size-4" style={{ color: "var(--amber)" }} />,
    }}
    position="top-center"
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
