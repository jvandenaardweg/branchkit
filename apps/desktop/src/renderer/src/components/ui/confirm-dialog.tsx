import { zodResolver } from "@hookform/resolvers/zod";
import { type ReactNode, useEffect } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "./button";
import { DialogActions, DialogDescription, DialogPopup, DialogRoot, DialogTitle } from "./dialog";
import { Input } from "./input";

interface ConfirmDialogProps {
  /** Swaps the confirm label and locks the dialog open while the action runs. */
  busy?: boolean;
  busyLabel?: string;
  /** Extra dialog body (advisory lists, checkboxes, log streams, errors). */
  children?: ReactNode;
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
 *
 * The type-to-confirm gate is a minimal react-hook-form: a zod refine that the typed
 * text equals `expected`, with `formState.isValid` gating the confirm button — the same
 * validation model as the project forms, so every gated input behaves identically.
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
  const expected = typeToConfirm?.expected;
  const { watch, setValue, reset, trigger, formState } = useForm<{ confirmText: string }>({
    resolver: zodResolver(
      z.object({ confirmText: z.string() }).refine((values) => expected === undefined || values.confirmText === expected)
    ),
    defaultValues: { confirmText: "" },
    mode: "onChange",
  });
  // Reset the typed gate whenever the dialog opens or closes.
  useEffect(() => {
    reset({ confirmText: "" });
  }, [open, reset]);
  // Re-validate whenever `expected` changes. A resolver/prop change is NOT an RHF
  // validation trigger, so without this `formState.isValid` stays stale when the gate
  // turns on mid-dialog (e.g. the delete-project "also drop databases" checkbox flips
  // typeToConfirm from undefined to defined) — which would leave the confirm button
  // unlocked without the user having typed `expected`.
  useEffect(() => {
    trigger();
  }, [expected, trigger]);

  const typeGateLocked = typeToConfirm !== undefined && !formState.isValid;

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
              onChange={(event) => setValue("confirmText", event.target.value, { shouldValidate: true })}
              placeholder={typeToConfirm.placeholder ?? typeToConfirm.expected}
              value={watch("confirmText")}
            />
          </div>
        ) : null}
        <DialogActions>
          <Button
            disabled={busy || confirmDisabled || typeGateLocked}
            onClick={onConfirm}
            variant={tone === "snapshot" ? "snapshot" : "destructive"}
          >
            {busy ? (busyLabel ?? confirmLabel) : confirmLabel}
          </Button>
          <Button disabled={busy} onClick={() => onOpenChange(false)} variant="outline">
            Cancel
          </Button>
        </DialogActions>
      </DialogPopup>
    </DialogRoot>
  );
}
