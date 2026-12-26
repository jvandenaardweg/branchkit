import type { ReactNode } from "react";

import { Drawings } from "./figures";
import type { FigureName } from "./figures";

/** In an article: `children` says what the drawing shows, for who can't see it too. */
export function Figure({ of, title, children }: { of: FigureName; title: string; children: ReactNode }) {
  return (
    <figure className="fig">
      <div className="plate">
        <Drawings of={of} />
      </div>
      <figcaption>
        <p>
          <b>{title}</b>
        </p>
        {children}
      </figcaption>
    </figure>
  );
}
