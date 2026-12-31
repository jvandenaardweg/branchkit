import { useEffect } from "react";

import { articlePath, dayOf, markdownPath } from "../blog/articles";
import { BarList, ListName, showMarked, WithContents } from "../blog/contents";
import { CopyPage } from "../blog/copy-page";
import { MARKDOWN } from "../blog/elements";
import { GreenSquares } from "../blog/green-squares";
import { Layout } from "../blog/layout";
import { useMore } from "../blog/use-more";
import { REPO } from "../home/commands";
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
      <ListName>{name}</ListName>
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

/** Next to the text. On a low screen it starts with the page the reader is on in the middle. */
function Menu({ page }: { page: DocPage }) {
  const { part: menu, more } = useMore<HTMLElement>();

  useEffect(() => showMarked(menu.current as HTMLElement), [page, menu]);

  return (
    <nav className="doc-menu fades" aria-label="Docs" data-more={more} ref={menu}>
      <Pages page={page} />
    </nav>
  );
}

/** On small screens, where there is no room for the menu next to the text. */
const AllPages = ({ page }: { page: DocPage }) => (
  <BarList
    id="all-pages"
    label="All docs"
    className="all-pages"
    says={
      <>
        <Glyph name="list" />
        All docs
      </>
    }
  >
    <div className="groups">
      <Pages page={page} />
    </div>
  </BarList>
);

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
              <small>{side}</small> <b>{other.name}</b>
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
    <Layout place="docs" path={path} content="text" install={page === PAGES.start}>
      <article>
        <div className="cell a-head">
          <GreenSquares slug={path} />
          <div>
            <div className="first-row">
              <Path page={page} />
              <CopyPage path={path} text={() => markdownAt(path)} />
            </div>
            <h1>{heading}</h1>
          </div>
        </div>
        <div className="doc-columns">
          <div className="cell doc-side">
            <Menu page={page} />
          </div>
          <WithContents parts={contents} label="On this page" before={<AllPages page={page} />}>
            <div id="text" className="cell text prose prose-invert max-w-none md:prose-lg">
              <Text components={PARTS} />
              {article && (
                <p className="related">
                  From the blog: <a href={articlePath(article.slug)}>{article.title}</a>
                </p>
              )}
              <p className="edit">
                <span>
                  Last changed on <time dateTime={updated}>{dayOf(updated)}</time>
                </span>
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
