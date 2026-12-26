import { useEffect, useId, useState } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { REPO } from "../home/commands";
import { CopyButton, External, Footer, Install, Logo } from "../home/parts";
import { ALL, articlePath, AUTHOR, BLOG, dayOf, inOrder, markdownPath, SUBJECTS } from "./articles";
import type { Article, Subject } from "./articles";
import photo from "./author.jpg";
import { WithContents } from "./contents";
import { CopyPage } from "./copy-page";
import { Cover } from "./cover";
import { Figure } from "./figure";
import { InstallBox } from "./install";
import { startBlog } from "./start";
import { Opening, Ways } from "./ways";

import "./blog.css";

const Day = ({ date }: { date: string }) => <time dateTime={date}>{dayOf(date)}</time>;

/** The bar at the top, the footer and the buttons of every page under /blog. */
function BlogLayout({ children, path = "/blog" }: { children: ReactNode; path?: string }) {
  useEffect(startBlog, []);
  return (
    <div className="blog">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="top">
        <a className="brand" href="/">
          <Logo />
          Branchkit
        </a>
        <a className="nav" href="/blog" aria-current={path === "/blog" ? "page" : "true"}>
          Blog
        </a>
        <External className="gh" href={REPO}>
          GitHub
        </External>
        <CopyButton kind="prompt" place="blog">
          Copy install prompt
        </CopyButton>
      </header>
      <main id="main">
        <div className="body">{children}</div>
      </main>
      <Install place="blog" />
      <Footer markdown={markdownPath(path)} />
      <div className="sr" role="status" aria-live="polite" id="live" />
    </div>
  );
}

interface CardProps {
  article: Article;
  big?: boolean;
  heading?: "h2" | "h3";
}
/** The whole card is the link. What looks like a button shows that, also without a mouse to point at it. */
const Card = ({ article, big, heading: Heading = "h2" }: CardProps) => (
  <a className={big ? "cell a-card big" : "cell a-card"} href={articlePath(article.slug)}>
    {article.cover && (
      <div className="panel">
        <Cover scene={article.cover} />
      </div>
    )}
    <div className="txt">
      <p className="meta">
        <span>{article.subject}</span>
        <Day date={article.published} />
      </p>
      <Heading>{article.title}</Heading>
      <p>{article.summary}</p>
      <div className="go">
        <span className="btn line">Read the article</span>
      </div>
    </div>
  </a>
);

/** With fewer articles there is nothing to filter. */
const FILTER_FROM = 6;

export function BlogPage({ articles = ALL }: { articles?: Article[] }) {
  const [subject, setSubject] = useState<Subject>();
  const filter = articles.length >= FILTER_FROM;
  const list = inOrder(articles).filter((article) => !subject || article.subject === subject);
  // One, two or four articles fill the page best as large cards.
  const all = [1, 2, 4].includes(list.length);
  const isBig = ({ first }: Article) => all || (first && !subject);
  const [big, others] = [list.filter(isBig), list.filter((article) => !isBig(article))];
  const count = subject
    ? `${list.length} ${list.length === 1 ? "article" : "articles"} about ${subject.toLowerCase()}`
    : `All ${articles.length} articles`;
  return (
    <BlogLayout>
      <div className="cell a-head">
        <h1>{BLOG.title}</h1>
        <p className="sub">{BLOG.description}</p>
      </div>
      {filter && (
        <div className="cell filter">
          <div role="group" aria-label="Subject">
            {[undefined, ...SUBJECTS.filter((name) => articles.some((article) => article.subject === name))].map((name) => (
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
          {big.map((article) => (
            <Card article={article} big key={article.slug} />
          ))}
        </div>
      )}
      {others.length > 0 && (
        <div className="grid three">
          {others.map((article) => (
            <Card article={article} key={article.slug} />
          ))}
        </div>
      )}
    </BlogLayout>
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

const ELEMENTS = {
  a: External,
  code: InlineCode,
  pre: Code,
  Table,
  Figure,
  Install: InstallBox,
  Ways,
  Opening,
  H2: heading("h2"),
  H3: heading("h3"),
};

/** The name is always next to it, so the picture itself needs no text. */
const Photo = ({ size }: { size: number }) => <img className="author" src={photo} width={size} height={size} alt="" />;

interface ArticlePageProps {
  article: Article;
  /** A whole .mdx file. */
  text: typeof import("*.mdx");
  articles?: Article[];
}
export function ArticlePage({ article, text, articles = ALL }: ArticlePageProps) {
  const { default: Text, contents, sources } = text;
  // The ones about the same subject first.
  const isRelated = ({ subject }: Article) => subject === article.subject;
  const others = articles.filter(({ slug }) => slug !== article.slug);
  const next = [...others.filter(isRelated), ...others.filter((other) => !isRelated(other))].slice(0, 3);
  return (
    <BlogLayout path={articlePath(article.slug)}>
      <article>
        <div className={article.cover ? "cell a-head with-cover" : "cell a-head"}>
          <div>
            <p className="over">
              <a href="/blog">Blog</a>
            </p>
            <h1>{article.title}</h1>
            <p className="sub">{article.description}</p>
          </div>
          {article.cover && <Cover scene={article.cover} />}
        </div>
        <div className="cell strip">
          <div className="by">
            <Photo size={48} />
            <p className="meta">
              By <External href={AUTHOR.url}>{AUTHOR.name}</External>, creator of Branchkit{" "}
              <span className="whole">
                <i>· </i>
                <Day date={article.published} />
              </span>{" "}
              {article.updated !== article.published && (
                <span className="whole">
                  <i>· </i>
                  Updated on <Day date={article.updated} />
                </span>
              )}
            </p>
          </div>
          <CopyPage article={article} text={text} />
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
                <br />
                Creator of Branchkit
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
              <Card article={other} heading="h3" key={other.slug} />
            ))}
          </div>
        </>
      )}
    </BlogLayout>
  );
}
