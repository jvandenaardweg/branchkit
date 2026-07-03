import { type ReactNode, useEffect, useState } from "react";
import { Button } from "./button";
import { DialogActions, DialogDescription, DialogPopup, DialogRoot, DialogTitle } from "./dialog";
import { Input } from "./input";

interface ConfirmDialogProps {
  /** Extra dialog body (advisory lists, checkboxes, log streams, errors). */
  children?: ReactNode;
  /** Swaps the confirm label and locks the dialog open while the action runs. */
  busy?: boolean;
  busyLabel?: string;
  confirmDisabled?: boolean;
  confirmLabel: string;
  description?: ReactNode;
  onConfirm: () => void;
  /** Cancel (the only close path) calls this with false — reset parent state here. */
  onOpenChange: (open: boolean) => void;
  open: boolean;
  title: ReactNode;
  /** destructive = red (data loss), snapshot = amber (overwrites base/snapshot). */
  tone: "destructive" | "snapshot";
  /** Gate the confirm button on the user typing `expected` verbatim. */
  typeToConfirm?: { expected: string; placeholder?: string; prompt: ReactNode };
}

/**
 * The one confirm surface for destructive/irreversible actions. Built on
 * AlertDialog, so Esc/outside-click do not dismiss it — Cancel is the way out.
 */
export function ConfirmDialog({
  busy = false,
  busyLabel,
  children,
  confirmDisabled = false,
  confirmLabel,
  description,
  onConfirm,
  onOpenChange,
  open,
  title,
  tone,
  typeToConfirm,
}: ConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  // Reset the typed gate whenever the dialog opens or closes.
  useEffect(() => {
    setTyped("");
  }, [open]);

  const typeGateLocked = typeToConfirm !== undefined && typed !== typeToConfirm.expected;

  return (
    <DialogRoot onOpenChange={(next) => !busy && onOpenChange(next)} open={open}>
      <DialogPopup>
        <DialogTitle>{title}</DialogTitle>
        {description ? <DialogDescription>{description}</DialogDescription> : null}
        {children}
        {typeToConfirm ? (
          <div className="flex flex-col gap-2">
            <p className="text-amber text-xs">{typeToConfirm.prompt}</p>
            <Input
              onChange={(event) => setTyped(event.target.value)}
              placeholder={typeToConfirm.placeholder ?? typeToConfirm.expected}
              value={typed}
            />
          </div>
        ) : null}
        <DialogActions>
          <Button
            className="flex-1"
            disabled={busy || confirmDisabled || typeGateLocked}
            onClick={onConfirm}
            variant={tone === "snapshot" ? "snapshot" : "destructive"}
          >
            {busy ? (busyLabel ?? confirmLabel) : confirmLabel}
          </Button>
          <Button disabled={busy} onClick={() => onOpenChange(false)} variant="ghost">
            Cancel
          </Button>
        </DialogActions>
      </DialogPopup>
    </DialogRoot>
  );
}
