import type { ReactNode } from "react";

import { Picture } from "../home/drawing";
import { Logo } from "../home/parts";
import { WAYS } from "./figures";
import { Box, Lines, round } from "./scene";
import type { Place } from "./scene";

const place: Place = (x, y) => [round(100 + x * 200), round(56 + y * 84)];

interface WayProps {
  to: string;
  picture: keyof typeof WAYS;
  title: string;
  text: string;
  own?: boolean;
}
/** Its picture is a still without numbers: the words are right below it. */
const Way = ({ to, picture, title, text, own }: WayProps) => (
  <a className={own ? "way own" : "way"} href={to}>
    <Picture size={[400, 196]} className="still in">
      <Lines scene={WAYS[picture]} place={place} />
      {WAYS[picture].things.map(([icon, left, top, ink]) => {
        const [x, y] = place(left, top);
        return <Box icon={icon} x={x} y={y} size={58} ink={ink} key={`${left} ${top}`} />;
      })}
    </Picture>
    <span>
      <b>
        {own && <Logo />}
        {title}
      </b>
      {text}
    </span>
  </a>
);

/** Right after the introduction: the two ways through the article. The one with Branchkit is green, as on the homepage. */
export const Ways = ({ byHand, branchkit }: { byHand: WayProps; branchkit: Omit<WayProps, "to"> }) => (
  <nav className="ways" aria-label="Two ways">
    <Way {...byHand} />
    <Way {...branchkit} to="#branchkit" own />
  </nav>
);

/** Around the heading and the first paragraph of the part about Branchkit. */
export const Opening = ({ children }: { children: ReactNode }) => (
  <div className="opening own">
    <p className="name">
      <Logo />
      Branchkit
    </p>
    {children}
  </div>
);
