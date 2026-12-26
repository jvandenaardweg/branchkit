import { useEffect, useId, useState } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { REPO } from "../home/commands";
import { CopyButton, External, Footer, Install, Logo } from "../home/parts";
import photo from "./author.jpg";
import { WithContents } from "./contents";
import { Cover } from "./cover";
import { Figure } from "./figure";
import { AUTHOR, GUIDES, SUBJECTS } from "./guides";
import type { Guide, Subject } from "./guides";
import { startGuides } from "./start";

import "./guides.css";

const Day = ({ date }: { date: string }) => (
  <time dateTime={date}>{new Date(date).toLocaleDateString("en-GB", { dateStyle: "long", timeZone: "UTC" })}</time>
);

/** The bar at the top, the footer and the buttons of every page under /guides. */
function GuidesLayout({ children, inside = false }: { children: ReactNode; inside?: boolean }) {
  useEffect(startGuides, []);
  return (
    <div className="guides">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="top">
        <a className="brand" href="/">
          <Logo />
          Branchkit
        </a>
        <a className="nav" href="/guides" aria-current={inside ? "true" : "page"}>
          Guides
        </a>
        <External className="gh" href={REPO}>
          GitHub
        </External>
        <CopyButton kind="prompt" place="guides">
          Copy install prompt
        </CopyButton>
      </header>
      <main id="main">
        <div className="body">{children}</div>
      </main>
      <Install place="guides" />
      <Footer />
      <div className="sr" role="status" aria-live="polite" id="live" />
    </div>
  );
}

interface CardProps {
  guide: Guide;
  big?: boolean;
  begin?: boolean;
  heading?: "h2" | "h3";
}
const Card = ({ guide, big, begin, heading: Heading = "h2" }: CardProps) => (
  <a className={big ? "cell g-card big" : "cell g-card"} href={`/guides/${guide.slug}`}>
    <div className="panel">
      <Cover scene={guide.cover} />
    </div>
    <div className="txt">
      {begin && <p className="small">Start here</p>}
      <Heading>{guide.title}</Heading>
      <p>{guide.summary}</p>
      <p className="meta">
        <span>{guide.subject}</span>
        <Day date={guide.published} />
      </p>
    </div>
  </a>
);

const ALL: Guide[] = Object.values(GUIDES);
/** With fewer guides there is nothing to filter. */
const FILTER_FROM = 6;

export function GuidesPage({ guides = ALL }: { guides?: Guide[] }) {
  const [subject, setSubject] = useState<Subject>();
  const filter = guides.length >= FILTER_FROM;
  const list = [...guides.filter(({ first }) => first), ...guides.filter(({ first }) => !first)].filter(
    (guide) => !subject || guide.subject === subject
  );
  // One, two or four guides fill the page best as large cards.
  const all = [1, 2, 4].includes(list.length);
  const isBig = ({ first }: Guide) => all || (first && !subject);
  const [big, others] = [list.filter(isBig), list.filter((guide) => !isBig(guide))];
  const count = subject
    ? `${list.length} ${list.length === 1 ? "guide" : "guides"} about ${subject.toLowerCase()}`
    : `All ${guides.length} guides`;
  return (
    <GuidesLayout>
      <div className="cell g-head">
        <h1>Several branches, one local Postgres.</h1>
        <p className="sub">
          Guides for working on more than one branch at a time, with commands you can copy. Each one was run before it was published.
        </p>
      </div>
      {filter && (
        <div className="cell filter">
          <div role="group" aria-label="Subject">
            {[undefined, ...SUBJECTS.filter((name) => guides.some((guide) => guide.subject === name))].map((name) => (
              <button
                type="button"
                aria-pressed={name === subject}
                onClick={({ currentTarget }) => {
                  setSubject(name);
                  currentTarget.scrollIntoView({ inline: "center", block: "nearest" });
                }}
                key={name ?? "All"}
              >
                {name ?? "All"}
              </button>
            ))}
          </div>
          <p className="sr" role="status">
            {count}
          </p>
        </div>
      )}
      {big.length > 0 && (
        <div className="grid two">
          {big.map((guide) => (
            <Card guide={guide} big begin={guide.first && !subject && guides.length > 1} key={guide.slug} />
          ))}
        </div>
      )}
      {others.length > 0 && (
        <div className="grid three">
          {others.map((guide) => (
            <Card guide={guide} key={guide.slug} />
          ))}
        </div>
      )}
    </GuidesLayout>
  );
}

const CopyIcon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path className="copy-icon" d={d} />
    <path className="done-icon" d="m5 12.500 4.500 4.500L19 7.500" />
  </svg>
);

/** A block of code, which Shiki already colored (highlight.ts). What a terminal prints is not there to copy. */
function Code({ children, "data-lang": lang, ...pre }: ComponentPropsWithoutRef<"pre"> & { "data-lang"?: string }) {
  const id = useId();
  const output = lang === "ansi";
  return (
    <div className={output ? "code out" : "code"}>
      {/* A long line goes on under itself, so there is nothing to scroll with the keyboard. */}
      <pre {...pre} id={id} tabIndex={undefined}>
        {children}
      </pre>
      {!output && (
        <button className="copy" type="button" aria-label="Copy:" id={`${id}copy`} aria-labelledby={`${id}copy ${id}`}>
          <CopyIcon d="M9 9h11v11H9zM15 9V4H4v11h5" />
        </button>
      )}
    </div>
  );
}

/** The first cell of a row says what the row is about. On phones the other cells go under it, each with the name of its column. */
function Table({ caption, head, rows }: { caption: string; head: string[]; rows: ReactNode[][] }) {
  return (
    <table>
      <caption>{caption}</caption>
      <thead>
        <tr>
          {[caption, ...head].map((name) => (
            <th scope="col" key={name}>
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, ...cells]) => (
          <tr key={String(name)}>
            <th scope="row">{name}</th>
            {cells.map((cell, i) => (
              <td data-name={head[i]} key={head[i]}>
                <span>{cell}</span>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A name in the text, such as add-sale, stays on one line. A command may go on at the next word. */
const InlineCode = ({ children, ...code }: ComponentPropsWithoutRef<"code">) => (
  <code className={typeof children === "string" && !children.includes(" ") ? "whole" : undefined} {...code}>
    {children}
  </code>
);

/** A heading with a link to itself on its left, which shows when you point at the heading. */
const heading = (Tag: "h2" | "h3") =>
  function Heading({ id, children }: { id: string; children: string }) {
    return (
      <Tag id={id} aria-labelledby={`${id}-text`}>
        <a className="to-here" href={`#${id}`} aria-label={`Copy link to: ${children}`}>
          <CopyIcon d="M10 14a5 5 0 0 0 7.100 0l3-3a5 5 0 0 0-7.100-7.100l-1.500 1.500M14 10a5 5 0 0 0-7.100 0l-3 3a5 5 0 0 0 7.100 7.100l1.500-1.500" />
        </a>
        <span id={`${id}-text`}>{children}</span>
      </Tag>
    );
  };

/** The answer first, for who reads nothing else. It is not in the contents, since it is right above them. */
const Takeaways = ({ children }: { children: ReactNode }) => (
  <section className="takeaways" aria-labelledby="takeaways">
    <h2 id="takeaways">Key takeaways</h2>
    {children}
  </section>
);

const ELEMENTS = { a: External, code: InlineCode, pre: Code, Table, Figure, Takeaways, H2: heading("h2"), H3: heading("h3") };

/** The name is always next to it, so the picture itself needs no text. */
const Photo = ({ size }: { size: number }) => <img className="author" src={photo} width={size} height={size} alt="" />;

interface GuidePageProps {
  guide: Guide;
  /** A whole .mdx file. */
  text: typeof import("*.mdx");
  guides?: Guide[];
}
export function GuidePage({ guide, text, guides = ALL }: GuidePageProps) {
  const { default: Text, contents, sources } = text;
  // The ones about the same subject first.
  const isRelated = ({ subject }: Guide) => subject === guide.subject;
  const others = guides.filter(({ slug }) => slug !== guide.slug);
  const next = [...others.filter(isRelated), ...others.filter((other) => !isRelated(other))].slice(0, 3);
  return (
    <GuidesLayout inside>
      <article>
        <div className="cell g-head with-cover">
          <div>
            <p className="over">
              <a href="/guides">Guides</a>
            </p>
            <h1>{guide.title}</h1>
            <p className="sub">{guide.description}</p>
            <div className="by">
              <Photo size={48} />
              <p className="meta">
                By <External href={AUTHOR.url}>{AUTHOR.name}</External>, who makes Branchkit, on <Day date={guide.published} />
                {guide.updated !== guide.published && (
                  <>
                    .{" "}
                    <span className="whole">
                      Updated on <Day date={guide.updated} />
                    </span>
                  </>
                )}
              </p>
            </div>
          </div>
          <Cover scene={guide.cover} />
        </div>
        <WithContents parts={contents}>
          <div className="cell prose">
            <Text components={ELEMENTS} />
          </div>
        </WithContents>
        <div className="trust">
          <div className="cell">
            <p className="small">Written by</p>
            <div className="by">
              <Photo size={64} />
              <p>
                <b>{AUTHOR.name}</b>
              </p>
            </div>
            <p>
              Branchkit began as an internal tool at Promptwatch, where I’m the founding engineer. It kept our branches from breaking each
              other’s databases. In July 2026 it became a project of its own, and I still use it at Promptwatch all the time.
            </p>
            <p className="links">
              <External href={AUTHOR.url}>GitHub</External> <External href={AUTHOR.linkedin}>LinkedIn</External>
            </p>
          </div>
          <div className="cell">
            <p className="small">Sources</p>
            <ul>
              {sources.map(([name, url]) => (
                <li key={url}>
                  <External href={url}>{name}</External>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </article>
      {next.length > 0 && (
        <>
          <div className="cell next-head">
            <h2>Read next</h2>
          </div>
          <div className={next.length === 3 ? "grid three" : "grid two"}>
            {next.map((other) => (
              <Card guide={other} heading="h3" key={other.slug} />
            ))}
          </div>
        </>
      )}
    </GuidesLayout>
  );
}
