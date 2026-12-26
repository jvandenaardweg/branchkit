import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { SITE } from "../home/commands";
import { copyText, say } from "../home/copy";
import { articlePath, markdownPath } from "./articles";
import type { Article } from "./articles";
import { useDisclosure } from "./disclosure";
import { articleMarkdown } from "./markdown";

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={d} />
  </svg>
);
const PAGES = "M9 9h11v11H9zM15 9V4H4v11h5";
const FILE = "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6";
const LINK =
  "M10 14a5 5 0 0 0 7.100 0l3-3a5 5 0 0 0-7.100-7.100l-1.500 1.500M14 10a5 5 0 0 0-7.100 0l-3 3a5 5 0 0 0 7.100 7.100l1.500-1.500";
const CHECK = "m5 12.500 4.500 4.500L19 7.500";

const Way = ({ icon, name, children }: { icon: string; name: string; children: ReactNode }) => (
  <>
    <Icon d={icon} />
    <span>
      <b>{name}</b>
      {children}
    </span>
  </>
);

/** Copies the article as markdown. The arrow next to it opens a list with the other ways to take the article along. */
export function CopyPage({ article, text }: { article: Article; text: typeof import("*.mdx") }) {
  const { box, button, open, setOpen } = useDisclosure<HTMLDivElement>();
  const main = useRef<HTMLButtonElement>(null);
  /** What the button says for two seconds after a click. */
  const [said, setSaid] = useState<{ label: string; ok: boolean }>();
  useEffect(() => {
    const timer = setTimeout(() => setSaid(undefined), 2000);
    return () => clearTimeout(timer);
  }, [said]);
  const path = articlePath(article.slug);

  const copy = async (what: string, done: string) => {
    // The text is made here and not fetched: Safari only lets a page copy right after the tap.
    const ok = await copyText(what);
    setOpen(false);
    setSaid({ label: ok ? done : "Copy failed", ok });
    say(ok ? `${done}.` : "Copying did not work.");
    main.current?.focus({ preventScroll: true });
  };
  const copyPage = () => copy(articleMarkdown(article, text), "Copied");

  return (
    <div className="copy-page" ref={box}>
      <button className="btn line" type="button" onClick={copyPage} ref={main}>
        <Icon d={said?.ok ? CHECK : PAGES} />
        <span>{said?.label ?? "Copy page"}</span>
      </button>
      <button
        className="btn line"
        type="button"
        aria-label="More ways to copy"
        aria-expanded={open}
        aria-controls="copy-ways"
        onClick={() => setOpen(!open)}
        ref={button}
      >
        <Icon d="m7 10 5 5 5-5" />
      </button>
      <ul id="copy-ways" hidden={!open}>
        <li>
          <button type="button" onClick={copyPage}>
            <Way icon={PAGES} name="Copy page">
              As Markdown, for your coding agent
            </Way>
          </button>
        </li>
        <li>
          <a href={markdownPath(path)}>
            <Way icon={FILE} name="View as Markdown">
              This page as plain text
            </Way>
          </a>
        </li>
        <li>
          <button type="button" onClick={() => copy(SITE + path, "URL copied")}>
            <Way icon={LINK} name="Copy URL">
              The link to this page
            </Way>
          </button>
        </li>
      </ul>
    </div>
  );
}
