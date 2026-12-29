import { useEffect, useRef, useState } from "react";

/**
 * For something that scrolls one way, down or to the right: on which sides there is more than you see, `before`, `after` or both. The
 * styles can't tell: a scroll-driven animation in CSS stays where it was when the window grows and nothing scrolls any more.
 */
export function useMore<T extends HTMLElement>() {
  const part = useRef<T>(null);
  const [more, setMore] = useState<string>();

  useEffect(() => {
    const current = part.current as T;

    const look = () => {
      const before = current.scrollTop + current.scrollLeft;
      const after = current.scrollHeight - current.clientHeight + current.scrollWidth - current.clientWidth - before;
      const sides = [before > 1 && "before", after > 1 && "after"].filter(Boolean);

      setMore(sides.join(" ") || undefined);
    };

    // It looks once right away too.
    const sizes = new ResizeObserver(look);

    sizes.observe(current);
    current.addEventListener("scroll", look, { passive: true });

    return () => {
      sizes.disconnect();
      current.removeEventListener("scroll", look);
    };
  }, []);

  return { part, more };
}
