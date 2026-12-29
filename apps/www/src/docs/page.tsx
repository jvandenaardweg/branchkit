import { articlePath, dayOf, markdownPath } from "../blog/articles";
import { WithContents } from "../blog/contents";
import { CopyPage } from "../blog/copy-page";
import { MARKDOWN } from "../blog/elements";
import { GreenSquares } from "../blog/green-squares";
import { Layout } from "../blog/layout";
import { REPO } from "../home/commands";
import { useDisclosure } from "../home/disclosure";
import { Glyph } from "../home/drawing";
import { External } from "../home/parts";
import { ALL_PAGES, fileOf, MENU, PAGES } from "./pages";
import type { DocPage } from "./pages";

import "./docs.css";

/** The file itself, as the .md address of the page has it. */
async function markdownAt(path: string) {
  const address = markdownPath(path);
  const answer = await fetch(address);

  if (!answer.ok) {
    throw new Error(`${address} answers ${answer.status}`);
  }

  return answer.text();
}

/** A picture from docs/images. `wide` and `narrow` are the same one, drawn for two widths: docs.css shows one of them. */
const Drawing = ({ alt, title, ...drawn }: { alt: string; title: string; wide: string; narrow: string }) => (
  <figure className="drawing not-prose">
    <div role="img" aria-label={alt}>
      {(["wide", "narrow"] as const).map((width) => (
        // oxlint-disable-next-line react/no-danger -- a file of this repo, put in the page while the site is built
        <div className={width} key={width} dangerouslySetInnerHTML={{ __html: drawn[width] }} />
      ))}
    </div>
    <figcaption>{title}</figcaption>
  </figure>
);

const PARTS = { ...MARKDOWN, figure: Drawing };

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
            <a className="cell" href={other.path} key={side}>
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
  const { path, updated, article } = page;

  return (
    <Layout place="docs" path={path} content="text">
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
            <div id="text" className="cell text prose prose-invert max-w-none md:prose-lg">
              <Text components={PARTS} />
              {article && (
                <p className="related">
                  From the blog: <a href={articlePath(article.slug)}>{article.title}</a>
                </p>
              )}
              <p className="edit">
                <External href={`${REPO}/edit/main/docs/${fileOf(page)}`}>Improve this page on GitHub</External>
              </p>
            </div>
          </WithContents>
        </div>
      </article>
      <Around page={page} />
    </Layout>
  );
}
