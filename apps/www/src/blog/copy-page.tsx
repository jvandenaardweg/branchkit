import { useRef } from "react";
import type { ReactNode } from "react";

import { SITE } from "../home/commands";
import { useDisclosure } from "../home/disclosure";
import { Glyph } from "../home/drawing";
import type { ICONS } from "../home/drawing";
import { articlePath, markdownPath } from "./articles";
import type { Article } from "./articles";
import { articleMarkdown } from "./markdown";
import { useCopy } from "./use-copy";

const Way = ({ icon, name, children }: { icon: keyof typeof ICONS; name: string; children: ReactNode }) => (
  <>
    <Glyph name={icon} />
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
  const { result, copy } = useCopy();
  const path = articlePath(article.slug);

  /** The list closes, and the keyboard goes on from the button that says what happened. */
  const take = async (what: string, done?: string) => {
    await copy(what, done);
    setOpen(false);
    main.current?.focus({ preventScroll: true });
  };

  // The text is made here and not fetched: Safari only lets a page copy right after the tap.
  const copyPage = () => take(articleMarkdown(article, text));
  const label = result && (result.ok ? result.done : "Copy failed");

  return (
    <div className="copy-page" ref={box}>
      <button className="btn line" type="button" onClick={copyPage} ref={main}>
        <Glyph name={result?.ok ? "check" : "copy"} />
        <span>{label ?? "Copy page"}</span>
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
        <Glyph name="chevron" />
      </button>
      <ul id="copy-ways" hidden={!open}>
        <li>
          <button type="button" onClick={copyPage}>
            <Way icon="copy" name="Copy page">
              As Markdown, for your coding agent
            </Way>
          </button>
        </li>
        <li>
          <a href={markdownPath(path)}>
            <Way icon="page" name="View as Markdown">
              This page as plain text
            </Way>
          </a>
        </li>
        <li>
          <button type="button" onClick={() => take(SITE + path, "URL copied")}>
            <Way icon="link" name="Copy URL">
              The link to this page
            </Way>
          </button>
        </li>
      </ul>
    </div>
  );
}
