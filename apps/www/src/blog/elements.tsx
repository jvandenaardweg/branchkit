import { Fragment, useEffect, useId, useRef, useState } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { ICONS } from "../home/drawing";
import { External } from "../home/parts";
import { $ } from "../home/stage";
import { useCopy } from "./use-copy";

const CopyIcon = ({ name }: { name: "copy" | "link" }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path className="copy-icon" d={ICONS[name]} />
    <path className="done-icon" d={ICONS.check} />
  </svg>
);

/**
 * A block of code, which Shiki already colored (highlight.ts). The button copies it as it is written, without the line breaks that a
 * narrow screen adds. What a terminal prints is not there to copy. Where that is too wide, Safari only scrolls it with the keyboard
 * when it can have the focus.
 */
function Code({ children, "data-lang": lang, ...pre }: ComponentPropsWithoutRef<"pre"> & { "data-lang"?: string }) {
  const id = useId();
  const block = useRef<HTMLPreElement>(null);
  const [scrolls, setScrolls] = useState(false);
  const { result, copy } = useCopy("Copying did not work. The text is selected, so you can copy it yourself.");
  const output = lang === "ansi" || lang === "text";

  useEffect(() => {
    const { current } = block as { current: HTMLPreElement };
    const sizes = new ResizeObserver(() => setScrolls(current.scrollWidth > current.clientWidth));

    sizes.observe(current);

    return () => sizes.disconnect();
  }, []);

  return (
    <div className={output ? "code out not-prose" : "code not-prose"}>
      <pre {...pre} id={id} tabIndex={scrolls ? 0 : undefined} ref={block}>
        {children}
      </pre>
      {!output && (
        <button
          className={result?.ok ? "copy copied" : "copy"}
          type="button"
          aria-label="Copy:"
          id={`${id}copy`}
          aria-labelledby={`${id}copy ${id}`}
          onClick={async ({ currentTarget }) => {
            const code = $("code", currentTarget.parentElement as HTMLElement);

            if (!(await copy(code.textContent))) {
              getSelection()?.selectAllChildren(code);
            }
          }}
        >
          <CopyIcon name="copy" />
        </button>
      )}
    </div>
  );
}

/** From how many letters on a word can be longer than a line on a phone, such as the path of a file. */
const LONG = 24;

/**
 * A name in the text, such as add-sale, stays on one line, and so does something short. A command may go on at the next word, never in the
 * middle of an option.
 */
function InlineCode({ children, ...code }: ComponentPropsWithoutRef<"code">) {
  // Shiki made the ones in a block of code.
  if (typeof children !== "string") {
    return <code {...code}>{children}</code>;
  }

  const words = children.length < 12 ? [children] : children.split(" ");

  return (
    <code {...code}>
      {words.map((word, i) => (
        // oxlint-disable-next-line react/no-array-index-key -- the words of a text never change places
        <Fragment key={i}>
          {i > 0 && " "}
          <span className={word.length > LONG ? "long" : "whole"}>{word}</span>
        </Fragment>
      ))}
    </code>
  );
}

/** A heading with a link to itself on its left, which shows when you point at the heading. A click on it also copies its address. */
const heading = (Tag: "h2" | "h3" | "h4") =>
  function Heading({ id, children }: { id: string; children: ReactNode }) {
    const { result, copy } = useCopy();

    return (
      <Tag id={id} aria-labelledby={`${id}-text`}>
        <a
          className={result?.ok ? "to-here not-prose copied" : "to-here not-prose"}
          href={`#${id}`}
          id={`${id}-link`}
          aria-label="Copy link to:"
          aria-labelledby={`${id}-link ${id}-text`}
          onClick={({ currentTarget }) => copy(currentTarget.href)}
        >
          <CopyIcon name="link" />
        </a>
        <span id={`${id}-text`}>{children}</span>
      </Tag>
    );
  };

/** Another site opens in a new tab. A part of this article and another article stay in this one. */
const TextLink = ({ href, children }: { href: string; children: ReactNode }) =>
  href.startsWith("http") ? <External href={href}>{children}</External> : <a href={href}>{children}</a>;

/** What the parts of a text look like, in an article and in the docs. */
export const MARKDOWN = { a: TextLink, code: InlineCode, pre: Code, h2: heading("h2"), h3: heading("h3"), h4: heading("h4") };
