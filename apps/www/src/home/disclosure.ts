import { useEffect, useRef, useState } from "react";

/**
 * A button that opens something below it. Escape closes that again, and so does a tap or the focus on anything outside `box`.
 */
export function useDisclosure<T extends HTMLElement, B extends HTMLElement = HTMLButtonElement>() {
  const box = useRef<T>(null);
  const button = useRef<B>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;

    const onKey = ({ key }: KeyboardEvent) => {
      if (key !== "Escape") {
        return;
      }

      setOpen(false);
      button.current?.focus({ preventScroll: true });
    };

    const onOther = ({ target }: Event) => {
      if (!box.current?.contains(target as Node)) {
        setOpen(false);
      }
    };

    document.addEventListener("keydown", onKey, { signal });
    document.addEventListener("pointerdown", onOther, { signal });
    document.addEventListener("focusin", onOther, { signal });

    return () => controller.abort();
  }, [open]);

  return { box, button, open, setOpen };
}
