import { useEffect } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { REPO } from "../home/commands";
import { CopyButton, External, Footer, Install, Logo } from "../home/parts";
import { AUTHOR, GUIDES } from "./guides";
import type { Guide } from "./guides";
import { startGuides } from "./start";

import "./guides.css";

const Day = ({ date }: { date: string }) => (
  <time dateTime={date}>{new Date(date).toLocaleDateString("en-GB", { dateStyle: "long", timeZone: "UTC" })}</time>
);

/** The bar at the top, the footer and the buttons of every page under /guides. The markup is static, like the homepage's. */
function GuidesLayout({ children }: { children: ReactNode }) {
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
        <a className="nav" href="/guides">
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
      <Footer />
      <div className="sr" role="status" aria-live="polite" id="live" />
    </div>
  );
}

export function GuidesPage({ covers }: { covers: Record<string, ReactNode> }) {
  return (
    <GuidesLayout>
      <div className="cell g-head">
        <p className="over">Guides</p>
        <h1>Several branches, one local Postgres.</h1>
        <p className="sub">
          Guides for working on more than one branch at a time, with commands you can copy. Each one was run before it was published.
        </p>
      </div>
      {Object.values(GUIDES).map(({ slug, title, description, updated }) => (
        <a className="lead-guide" href={`/guides/${slug}`} key={slug}>
          <div className="cell txt">
            <h2>{title}</h2>
            <p>{description}</p>
            <p className="meta">
              <Day date={updated} />
            </p>
          </div>
          <div className="cell panel">{covers[slug]}</div>
        </a>
      ))}
      <div className="gap" />
    </GuidesLayout>
  );
}

/** A block of code, which Shiki already colored (highlight.ts). What a terminal prints is not there to copy. */
function Code({ children, "data-lang": lang, ...pre }: ComponentPropsWithoutRef<"pre"> & { "data-lang"?: string }) {
  const output = lang === "ansi";
  return (
    <div className={output ? "code out" : "code"}>
      <pre {...pre}>{children}</pre>
      {!output && (
        <button className="copy" type="button" aria-label="Copy">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path className="copy-icon" d="M9 9h11v11H9zM15 9V4H4v11h5" />
            <path className="done-icon" d="m5 12.500 4.500 4.500L19 7.500" />
          </svg>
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
          {head.map((name) => (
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
              <td data-name={head[i + 1]} key={head[i + 1]}>
                <span>{cell}</span>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A name in the text, such as new-prices, stays on one line. A command may go on at the next word. */
const InlineCode = ({ children, ...code }: ComponentPropsWithoutRef<"code">) => (
  <code className={typeof children === "string" && !children.includes(" ") ? "whole" : undefined} {...code}>
    {children}
  </code>
);

const ELEMENTS = { a: External, code: InlineCode, pre: Code, Table };

/** `text` is a whole .mdx file. */
export function GuidePage({ guide, cover, text }: { guide: Guide; cover: ReactNode; text: typeof import("*.mdx") }) {
  const { default: Text, contents, tested, sources } = text;
  return (
    <GuidesLayout>
      <article>
        <div className="cell g-head with-cover">
          <div>
            <p className="over">
              <a href="/guides">Guides</a>
            </p>
            <h1>{guide.title}</h1>
            <p className="sub">{guide.description}</p>
            <p className="meta">
              By <External href={AUTHOR.url}>{AUTHOR.name}</External>, who makes Branchkit, on <Day date={guide.published} />
            </p>
          </div>
          {cover}
        </div>
        <div className="cols">
          <div className="cell side">
            <nav aria-labelledby="contents">
              <p className="small" id="contents">
                In this guide
              </p>
              <ul className="toc">
                {contents.map(({ id, name, step }) => (
                  <li key={id}>
                    <a href={`#${id}`}>
                      {step && <b>{step}.</b>} {name}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          </div>
          <div className="cell prose">
            <Text components={ELEMENTS} />
          </div>
          <div className="cell side right">
            <div>
              <p className="small">Tested with</p>
              <dl className="facts">
                {tested.map(([what, version]) => (
                  <div key={what}>
                    <dt>{what}</dt>
                    <dd>{version}</dd>
                  </div>
                ))}
                <div>
                  <dt>Last checked</dt>
                  <dd>
                    <Day date={guide.updated} />
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
        <div className="trust">
          <div className="cell">
            <p className="small">Written by</p>
            <p>
              <b>{AUTHOR.name}</b>
            </p>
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
          <div className="cell">
            <p className="small">Something wrong?</p>
            <p>
              Every command here was run before this page went up. If one doesn’t work for you,{" "}
              <External href={`${REPO}/issues/new/choose`}>open an issue</External> and the guide gets fixed.
            </p>
          </div>
        </div>
      </article>
      <Install place="guides" />
    </GuidesLayout>
  );
}
