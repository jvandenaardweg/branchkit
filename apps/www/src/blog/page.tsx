import { useEffect, useId, useState } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { REPO } from "../home/commands";
import { startCopy } from "../home/copy";
import { ICONS } from "../home/drawing";
import { CopyButton, External, Footer, Install, Logo } from "../home/parts";
import { $, startAll } from "../home/stage";
import { startPictures } from "../home/start";
import { ALL, articlePath, AUTHOR, AUTHOR_PATH, BLOG, dayOf, inOrder, markdownPath, nextAfter, SUBJECTS, wasUpdated } from "./articles";
import type { Article, Subject } from "./articles";
import largePhoto from "./author-large.jpg";
import photo from "./author.jpg";
import { WithContents } from "./contents";
import { CopyPage } from "./copy-page";
import { Cover } from "./cover";
import { Figure } from "./figures";
import { GreenSquares } from "./green-squares";
import { InstallBox } from "./install";
import { useCopy } from "./use-copy";
import { Opening, Ways } from "./ways";

import "./blog.css";

const Day = ({ date }: { date: string }) => <time dateTime={date}>{dayOf(date)}</time>;

const startBlog = () => startAll({ pictures: startPictures, copy: startCopy });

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
        <CopyButton kind="prompt" place="blog" />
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
  /** Under an article, below a heading of its own. Without a date there, so nobody takes it for the date of the article itself. */
  next?: boolean;
}
/** The whole card is the link. What looks like a button shows that, also without a mouse to point at it. */
const Card = ({ article, big, next }: CardProps) => (
  <a className={big ? "cell a-card big" : "cell a-card"} href={articlePath(article.slug)}>
    {article.cover ? (
      <div className="panel">
        <Cover scene={article.cover} />
      </div>
    ) : (
      <GreenSquares slug={article.slug} />
    )}
    <div className="txt">
      <p className="meta">
        <span>{article.subject}</span>
        {!next && <Day date={article.published} />}
      </p>
      {next ? <h3>{article.title}</h3> : <h2>{article.title}</h2>}
      <p>{article.summary}</p>
      <div className="go">
        <span className="btn line">Read the article</span>
      </div>
    </div>
  </a>
);

/** One, two or four articles fill the page best as large cards. */
const fitsLarge = (count: number) => [1, 2, 4].includes(count);

/** With fewer articles there is nothing to filter. */
const FILTER_FROM = 6;

export function BlogPage({ articles = ALL }: { articles?: Article[] }) {
  const [subject, setSubject] = useState<Subject>();
  const filter = articles.length >= FILTER_FROM;
  const list = inOrder(articles).filter((article) => !subject || article.subject === subject);
  const all = fitsLarge(list.length);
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

const CopyIcon = ({ name }: { name: "copy" | "link" }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path className="copy-icon" d={ICONS[name]} />
    <path className="done-icon" d={ICONS.check} />
  </svg>
);

/**
 * A block of code, which Shiki already colored (highlight.ts). The button copies it as it is written, without the line breaks that a
 * narrow screen adds. What a terminal prints is not there to copy.
 */
function Code({ children, "data-lang": lang, ...pre }: ComponentPropsWithoutRef<"pre"> & { "data-lang"?: string }) {
  const id = useId();
  const { result, copy } = useCopy("Copying did not work. The text is selected, so you can copy it yourself.");
  const output = lang === "ansi";
  return (
    <div className={output ? "code out" : "code"}>
      <pre {...pre} id={id}>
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

/** A heading with a link to itself on its left, which shows when you point at the heading. A click on it also copies its address. */
const heading = (Tag: "h2" | "h3") =>
  function Heading({ id, children }: { id: string; children: ReactNode }) {
    const { result, copy } = useCopy();
    return (
      <Tag id={id} aria-labelledby={`${id}-text`}>
        <a
          className={result?.ok ? "to-here copied" : "to-here"}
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

const ELEMENTS = {
  a: TextLink,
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

/** The logos of the two sites, unchanged. LinkedIn wants its own at least 21 pixels high. */
const PROFILES = [
  {
    site: "GitHub",
    url: AUTHOR.url,
    logo: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
  },
  {
    site: "LinkedIn",
    url: AUTHOR.linkedin,
    logo: "M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z",
  },
];
const ProfileLogo = ({ logo }: { logo: string }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={logo} />
  </svg>
);
const Profiles = () => (
  <span className="profiles">
    {PROFILES.map(({ site, url, logo }) => (
      <External href={url} key={site}>
        <ProfileLogo logo={logo} />
        <span className="sr">Jordy on {site}</span>
      </External>
    ))}
  </span>
);

const AuthorLink = () => (
  <a href={AUTHOR_PATH} rel="author">
    {AUTHOR.name}
  </a>
);
const Story = () => (
  <>
    {AUTHOR.story[0]}
    <External href={AUTHOR.company.url}>{AUTHOR.company.name}</External>
    {AUTHOR.story[1]}
  </>
);

/** Who wrote it, in a box at the end of every article. */
const WrittenBy = () => (
  <section className="written-by" aria-label="Written by">
    <div className="by">
      <Photo size={44} />
      <p>
        <b>
          <AuthorLink />
        </b>
        <br />
        {AUTHOR.role}
      </p>
      <Profiles />
    </div>
    <p>
      <Story />
    </p>
  </section>
);

/** Who the author is, with every article, newest first. */
export function AuthorPage({ articles = ALL }: { articles?: Article[] }) {
  const large = fitsLarge(articles.length);
  return (
    <BlogLayout path={AUTHOR_PATH}>
      <div className="about">
        <GreenSquares />
        <div className="cell view" />
        <div className="cell person">
          <div>
            <img className="author" src={largePhoto} width={136} height={136} alt={AUTHOR.name} />
            <h1>{AUTHOR.name}</h1>
            <p>{AUTHOR.role}</p>
            <div className="links">
              {PROFILES.map(({ site, url, logo }) => (
                <External className="btn line" href={url} key={site}>
                  <ProfileLogo logo={logo} />
                  {site}
                </External>
              ))}
            </div>
          </div>
          <p className="tale">
            <Story />
          </p>
        </div>
      </div>
      <div className={large ? "grid two" : "grid three"}>
        {articles.map((article) => (
          <Card article={article} big={large} key={article.slug} />
        ))}
      </div>
    </BlogLayout>
  );
}

interface ArticlePageProps {
  article: Article;
  /** A whole .mdx file. */
  text: typeof import("*.mdx");
  articles?: Article[];
}
export function ArticlePage({ article, text, articles = ALL }: ArticlePageProps) {
  const { default: Text, contents } = text;
  const next = nextAfter(article, articles);
  return (
    <BlogLayout path={articlePath(article.slug)}>
      <article>
        <div className={article.cover ? "cell a-head with-cover" : "cell a-head"}>
          {!article.cover && <GreenSquares slug={article.slug} />}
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
            <div className="meta">
              <p className="name">
                <b>
                  <AuthorLink />
                </b>
                <Profiles />
              </p>
              <p>
                {AUTHOR.role}{" "}
                <span className="whole">
                  <i>· </i>
                  Published on <Day date={article.published} />
                </span>{" "}
                {wasUpdated(article) && (
                  <span className="whole">
                    <i>· </i>
                    Updated on <Day date={article.updated} />
                  </span>
                )}
              </p>
            </div>
          </div>
          <CopyPage article={article} text={text} />
        </div>
        <WithContents parts={contents}>
          <div className="cell prose">
            <Text components={ELEMENTS} />
            <WrittenBy />
          </div>
        </WithContents>
      </article>
      {next.length > 0 && (
        <>
          <div className="cell next-head">
            <h2>Read next</h2>
          </div>
          <div className={next.length === 3 ? "grid three" : "grid two"}>
            {next.map((other) => (
              <Card article={other} next key={other.slug} />
            ))}
          </div>
        </>
      )}
    </BlogLayout>
  );
}
