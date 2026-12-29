import { useEffect } from "react";

import { WithContents } from "../blog/contents";
import { CopyPage } from "../blog/copy-page";
import { GreenSquares } from "../blog/green-squares";
import { ELEMENTS } from "../blog/page";
import { REPO } from "../home/commands";
import { startCopy } from "../home/copy";
import { useDisclosure } from "../home/disclosure";
import { Glyph } from "../home/drawing";
import { External, Footer, Install } from "../home/parts";
import { startAll } from "../home/stage";
import { TopBar } from "../home/top-bar";
import { ALL_PAGES, MENU, PAGES } from "./pages";
import type { DocPage } from "./pages";

import "./docs.css";

const DOC_ELEMENTS = { ...ELEMENTS, h2: ELEMENTS.H2, h3: ELEMENTS.H3 };
const startDocs = () => startAll({ copy: startCopy });

const dayOf = (day: string) =>
  new Date(day).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** The file itself, as the .md address of the page has it. */
async function markdownAt(path: string) {
  const answer = await fetch(`${path}.md`);

  if (!answer.ok) {
    throw new Error(`${path}.md answers ${answer.status}`);
  }

  return answer.text();
}

/** Every page, by group. The one the reader is on is marked. */
const Pages = ({ page }: { page: DocPage }) =>
  MENU.map(({ name, pages }) => (
    <div key={name}>
      <p>{name}</p>
      <ul>
        {pages.map((other) => (
          <li key={other.path}>
            <a href={other.path} aria-current={other === page ? "page" : undefined}>
              {other.name}
            </a>
          </li>
        ))}
      </ul>
    </div>
  ));

/** On small screens, where there is no room for the menu next to the text. */
function AllPages({ page }: { page: DocPage }) {
  const { box, button, open, setOpen } = useDisclosure<HTMLDivElement>();

  return (
    <div className="all-pages" ref={box}>
      <button className="btn line" type="button" aria-expanded={open} aria-controls="all-pages" onClick={() => setOpen(!open)} ref={button}>
        <Glyph name="page" />
        All docs
        <Glyph name="chevron" />
      </button>
      <nav id="all-pages" aria-label="All docs" hidden={!open}>
        <Pages page={page} />
      </nav>
    </div>
  );
}

const Path = ({ page }: { page: DocPage }) => (
  <nav aria-label="Breadcrumb">
    <p className="over">
      <a href={PAGES.start.path}>Docs</a>
      {page !== PAGES.start && (
        <>
          <i>/</i>
          <span aria-current="page">{page.name}</span>
        </>
      )}
    </p>
  </nav>
);

const Around = ({ page }: { page: DocPage }) => {
  const at = ALL_PAGES.indexOf(page);

  return (
    <nav className="grid two around" aria-label="Previous and next page">
      {[
        { side: "Previous", other: ALL_PAGES[at - 1] },
        { side: "Next", other: ALL_PAGES[at + 1] },
      ].map(
        ({ side, other }) =>
          other && (
            <a className={`cell ${side.toLowerCase()}`} href={other.path} key={side}>
              <small>{side}</small>
              <b>{other.name}</b>
            </a>
          )
      )}
    </nav>
  );
};

export function DocsPage({ page, text }: { page: DocPage; text: typeof import("*.mdx") & { heading: string } }) {
  const { default: Text, heading, contents } = text;
  const { path, file, updated, article } = page;

  useEffect(startDocs, []);

  return (
    <div className="blog docs">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <TopBar path={path} />
      <main id="main">
        <div className="body">
          <article>
            <div className="cell a-head">
              <GreenSquares slug={path} color="gray" />
              <div>
                <Path page={page} />
                <h1>{heading}</h1>
              </div>
            </div>
            <div className="cell strip">
              <AllPages page={page} />
              <p className="changed">
                Last changed on <time dateTime={updated}>{dayOf(updated)}</time>
              </p>
              <CopyPage path={path} text={() => markdownAt(path)} />
            </div>
            <div className="doc-columns">
              <div className="cell doc-side">
                <nav className="doc-menu" aria-label="Docs">
                  <Pages page={page} />
                </nav>
              </div>
              <WithContents parts={contents} label="On this page">
                <div className="cell text prose prose-invert max-w-none md:prose-lg">
                  <Text components={DOC_ELEMENTS} />
                  {article && (
                    <p className="related">
                      From the blog: <a href={article.href}>{article.title}</a>
                    </p>
                  )}
                  <p className="edit">
                    <External href={`${REPO}/edit/main/docs/${file}`}>Improve this page on GitHub</External>
                  </p>
                </div>
              </WithContents>
            </div>
          </article>
          <Around page={page} />
        </div>
      </main>
      <Install place="docs" />
      <Footer markdown={`${path}.md`} />
      <div className="sr" role="status" aria-live="polite" id="live" />
    </div>
  );
}
